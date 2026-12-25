import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ruinSize', label: 'Ruin Size', min: 0.85, max: 1.12, step: 0.01, defaultValue: 1 },
  { type: 'slider', key: 'growth', label: 'Overgrowth', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.76);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.76), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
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

type Stop = readonly [x: number, y: number, halfWidth: number];
interface Rib {
  x: number;
  y: number;
  tx: number;
  ty: number;
  w: number;
}

/** A body along a smooth spine */
function sweep(stops: readonly Stop[], perSpan = 7): Rib[] {
  const ribs: Rib[] = [];
  const at = (i: number) => stops[clamp(i, 0, stops.length - 1)];
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = i === 0 ? 0 : 1; k <= perSpan; k++) {
      const t = k / perSpan;
      const curve = (j: 0 | 1 | 2) =>
        0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      ribs.push({ x: curve(0), y: curve(1), tx: 1, ty: 0, w: Math.max(0.003, curve(2)) });
    }
  }
  ribs.forEach((rib, i) => {
    const [p, q] = [ribs[Math.max(0, i - 1)], ribs[Math.min(ribs.length - 1, i + 1)]];
    const long = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    rib.tx = (q.x - p.x) / long;
    rib.ty = (q.y - p.y) / long;
  });
  return ribs;
}

/** The point at `t` along the body and `v` across it, from edge -1 to edge 1 */
function onBody(ribs: readonly Rib[], t: number, v: number): Dot {
  const f = clamp(t) * (ribs.length - 1);
  const i = Math.min(ribs.length - 2, Math.floor(f));
  const [a, b] = [ribs[i], ribs[i + 1]];
  const k = f - i;
  const w = mix(a.w, b.w, k) * v;
  return [mix(a.x, b.x, k) - mix(a.ty, b.ty, k) * w, mix(a.y, b.y, k) + mix(a.tx, b.tx, k) * w];
}

function traceHull(ctx: Ctx, ribs: readonly Rib[], v = 1) {
  ribs.forEach(({ x, y, tx, ty, w }, i) => (i ? ctx.lineTo(x - ty * w * v, y + tx * w * v) : ctx.moveTo(x - ty * w * v, y + tx * w * v)));
  [...ribs].reverse().forEach(({ x, y, tx, ty, w }) => ctx.lineTo(x + ty * w * v, y - tx * w * v));
  ctx.closePath();
}

interface Look {
  ink: string;
  pale: string;
  stone: string;
  shade: string;
  /** Fresh stone inside a break */
  inside: string;
  leaves: string[];
  bark: string;
  bloom: string;
  fig: string;
  gold: string;
  red: string;
  behind: string;
  brights: string[];
  skins: string[];
}

// ── Columns ─────────────────────────────────────────────────────────────────
// A column is one unit high and stands on y = 0. Order: 0 Doric, 1 Ionic, 2 Corinthian.

const BASE = [0, 0.1, 0.1];
const CAPITAL = [0.095, 0.1, 0.165];
const FLUTES = [-1.25, -0.9, -0.55, -0.2, 0.2, 0.55, 0.9, 1.25];
/** Half the width of the shaft, with the slight swelling that keeps it from looking hollow */
const girth = (t: number) => 0.086 * (1 - 0.2 * clamp(t) ** 1.7);

/** The edge of a break from left to right. The same rolls give the lower and the fallen half the same edge. */
const breakLine = (jag: readonly number[], r: number, lift = 0): Dot[] => jag.map((roll, i): Dot => [(i / (jag.length - 1)) * 2 * r - r, (roll - 0.5) * 0.09 - lift]);

function drawShaft(pen: Pen, look: Look, order: number, from: number, to: number, jag?: readonly number[], jagLow?: readonly number[]) {
  const length = 1 - BASE[order] - CAPITAL[order];
  const at = (t: number) => -BASE[order] - t * length;
  const [low, high] = [at(from), at(to)];
  const top: Dot[] = jag ? breakLine(jag, girth(to)).map(([x, y]) => [x, high + y]) : [[-girth(to), high], [girth(to), high]];
  const bottom: Dot[] = jagLow ? breakLine(jagLow, girth(from)).map(([x, y]) => [x, low + y]) : [[-girth(from), low], [girth(from), low]];
  if (jag) pen.poly(look.inside, [...top, ...breakLine([...jag].reverse(), girth(to) * 0.86, 0.035).map(([x, y]): Dot => [x, high + y]).reverse()]);
  if (jagLow) pen.poly(lerpColor(look.inside, look.ink, 0.16), [...bottom, ...breakLine([...jagLow].reverse(), girth(from) * 0.86, -0.035).map(([x, y]): Dot => [x, low + y]).reverse()]);
  const middle = mix(from, to, 0.5);
  const side = (s: number): Dot[] => [[s * girth(from), jagLow ? bottom[s < 0 ? 0 : bottom.length - 1][1] : low], [s * girth(middle), at(middle)], [s * girth(to), jag ? top[s < 0 ? 0 : top.length - 1][1] : high]];
  const outline = [...side(-1), ...top, ...side(1).reverse(), ...[...bottom].reverse()];
  pen.poly(look.stone, outline);
  pen.clip(
    (c) => {
      for (const point of outline) c.lineTo(...point);
      c.closePath();
    },
    () => {
      pen.poly(withAlpha(look.pale, 0.5), [[-girth(from) * 0.8, low + 0.05], [-girth(to) * 0.8, high - 0.05], [-girth(to) * 0.4, high - 0.05], [-girth(from) * 0.4, low + 0.05]], 0);
      pen.poly(withAlpha(look.shade, 0.75), [[girth(from) * 0.42, low + 0.05], [girth(to) * 0.42, high - 0.05], [girth(to) * 1.1, high - 0.05], [girth(from) * 1.1, low + 0.05]], 0);
      const groove = lerpColor(look.stone, look.ink, 0.42);
      for (const angle of FLUTES) {
        const u = Math.sin(angle);
        const wide = Math.cos(angle) * 0.008 + 0.003;
        pen.line(groove, wide, [u * girth(from), low + 0.05], [u * girth(middle), at(middle)], [u * girth(to), high - 0.05]);
      }
      // Joints between the drums
      for (const joint of [0.24, 0.5, 0.75]) pen.line(lerpColor(look.stone, look.ink, 0.5), 0.005, [-0.1, at(joint) - 0.003], [0, at(joint) + 0.003], [0.1, at(joint) - 0.003]);
    },
  );
}

function drawBase(pen: Pen, look: Look, order: number) {
  if (order === 0) return;
  pen.box(look.stone, -0.122, -0.032, 0.244, 0.032, 0.002);
  pen.box(look.stone, -0.114, -0.06, 0.228, 0.03, 0.015);
  pen.box(look.shade, -0.092, -0.074, 0.184, 0.016, 0);
  pen.box(look.stone, -0.104, -0.099, 0.208, 0.026, 0.013);
  for (const y of [-0.052, -0.092]) pen.line(look.pale, 0.006, [-0.095, y], [0, y - 0.001], [0.03, y]);
}

function drawCapital(pen: Pen, look: Look, order: number) {
  const { ctx } = pen;
  const groove = lerpColor(look.stone, look.ink, 0.5);
  const y = -1 + CAPITAL[order];
  if (order === 0) {
    for (const dy of [0.004, -0.008]) pen.line(groove, 0.005, [-0.072, y + dy], [0.072, y + dy]);
    pen.form(look.stone, (c) => {
      c.moveTo(-0.07, y - 0.012);
      c.bezierCurveTo(-0.09, y - 0.024, -0.118, y - 0.036, -0.122, y - 0.055);
      c.lineTo(0.122, y - 0.055);
      c.bezierCurveTo(0.118, y - 0.036, 0.09, y - 0.024, 0.07, y - 0.012);
      c.closePath();
    });
    pen.box(look.stone, -0.132, -1, 0.264, 0.042, 0);
    pen.line(look.pale, 0.007, [-0.122, -0.99], [0.122, -0.99]);
    return;
  }
  const scroll = (x: number, cy: number, r: number, side: number) => {
    pen.ball(look.stone, x, cy, r);
    ctx.beginPath();
    for (let i = 0; i <= 22; i++) {
      const angle = -Math.PI / 2 + side * i * 0.52;
      const far = r * 0.84 * (1 - i / 25);
      ctx.lineTo(x + Math.cos(angle) * far, cy + Math.sin(angle) * far);
    }
    ctx.lineWidth = Math.max(0.0055, 0.7 / pen.pixel);
    ctx.lineCap = 'round';
    ctx.strokeStyle = groove;
    ctx.stroke();
    pen.disc(groove, x, cy, r * 0.17);
  };
  if (order === 1) {
    pen.box(look.stone, -0.076, y - 0.03, 0.152, 0.032, 0.006);
    for (let i = -2; i <= 2; i++) pen.ball(look.pale, i * 0.027, y - 0.017, 0.009, 0.012, 0, 0.003);
    pen.form(look.stone, (c) => {
      c.moveTo(-0.115, -0.985);
      c.quadraticCurveTo(0, -0.958, 0.115, -0.985);
      c.lineTo(0.115, y - 0.036);
      c.quadraticCurveTo(0, y - 0.008, -0.115, y - 0.036);
      c.closePath();
    });
    for (const side of [-1, 1]) scroll(side * 0.112, y - 0.026, 0.047, side);
    pen.box(look.stone, -0.13, -1, 0.26, 0.022, 0.004);
    return;
  }
  // Two rows of acanthus leaves, small scrolls, and a slab with hollow sides
  pen.poly(look.shade, [[-0.07, y], [0.07, y], [0.098, -0.985], [-0.098, -0.985]]);
  const acanthus = (x: number, foot: number, w: number, h: number) => {
    pen.blob(look.stone, [[x - w * 0.3, foot], [x - w * 0.55, foot - h * 0.42], [x - w * 0.34, foot - h * 0.55], [x - w * 0.42, foot - h * 0.8], [x, foot - h], [x + w * 0.42, foot - h * 0.8], [x + w * 0.34, foot - h * 0.55], [x + w * 0.55, foot - h * 0.42], [x + w * 0.3, foot]], 0.005);
    pen.line(groove, 0.0045, [x, foot - h * 0.08], [x, foot - h * 0.8]);
    for (const s of [-1, 1]) pen.line(groove, 0.004, [x, foot - h * 0.24], [x + s * w * 0.3, foot - h * 0.42]);
  };
  for (const x of [-0.078, -0.026, 0.026, 0.078]) acanthus(x, y - 0.03, 0.05, 0.085);
  for (const side of [-1, 1]) scroll(side * 0.094, y - 0.117, 0.024, side);
  for (const x of [-0.058, 0, 0.058]) acanthus(x, y + 0.004, 0.056, 0.076);
  pen.form(look.stone, (c) => {
    c.moveTo(-0.134, -1);
    c.lineTo(0.134, -1);
    c.lineTo(0.128, -0.972);
    c.quadraticCurveTo(0, -0.982, -0.128, -0.972);
    c.closePath();
  });
  pen.ball(look.stone, 0, -0.984, 0.016, 0.014, 0, 0.004);
}

const drawColumn = (pen: Pen, look: Look, order: number) => {
  drawBase(pen, look, order);
  drawShaft(pen, look, order, 0, 1);
  drawCapital(pen, look, order);
};

/** Standing stump, and the rest of the same column on the ground, `way` left or right */
function drawBroken(pen: Pen, look: Look, order: number, cut: number, jag: readonly number[], way: number) {
  const seat = -BASE[order] - cut * (1 - BASE[order] - CAPITAL[order]);
  pen.at(way * 0.15, -0.112, 1, (p) => {
    p.at(0, 0, 1, (q) => {
      q.at(0, -seat, 1, (upper) => {
        drawShaft(upper, look, order, cut, 1, undefined, jag);
        drawCapital(upper, look, order);
      });
    }, way * (Math.PI / 2 + 0.045));
  });
  drawBase(pen, look, order);
  drawShaft(pen, look, order, 0, cut, jag);
}

// ── Walls ───────────────────────────────────────────────────────────────────

/** Beam on two columns: three bands, a frieze and a cornice; one end broken off. From x0 to x1, with its underside on y. */
function drawBeam(pen: Pen, look: Look, x0: number, x1: number, y: number, order: number, jag: readonly number[]) {
  const groove = lerpColor(look.stone, look.ink, 0.45);
  const end = jag.map((roll, i): Dot => [x1 + (roll - 0.5) * 0.09, y - (i / (jag.length - 1)) * 0.135]);
  pen.poly(look.inside, [...end, [x1 + 0.03, y - 0.13], [x1 + 0.045, y - 0.05]]);
  pen.poly(look.stone, [[x0, y], ...end, [x0, y - 0.135]]);
  for (const dy of [0.018, 0.036]) pen.line(groove, 0.004, [x0, y - dy], [x1 - 0.02, y - dy]);
  pen.box(look.stone, x0 - 0.008, y - 0.062, x1 - x0 - 0.03, 0.012, 0);
  for (let x = x0 + 0.03; x < x1 - 0.06; x += 0.078) {
    if (order === 0) for (const dx of [0, 0.013, 0.026]) pen.line(groove, 0.006, [x + dx, y - 0.074], [x + dx, y - 0.114]);
    else {
      pen.ctx.beginPath();
      for (let i = 0; i <= 14; i++) pen.ctx.lineTo(x + 0.02 + Math.cos(i * 0.6) * 0.02 * (1 - i / 17), y - 0.095 + Math.sin(i * 0.6) * 0.02 * (1 - i / 17));
      pen.ctx.lineWidth = Math.max(0.005, 0.7 / pen.pixel);
      pen.ctx.strokeStyle = groove;
      pen.ctx.stroke();
    }
  }
  for (let x = x0; x < x1 - 0.06; x += 0.024) pen.box(look.shade, x, y - 0.14, 0.014, 0.014, 0, 0.002);
  pen.poly(look.stone, [[x0 - 0.03, y - 0.168], [x1 - 0.06, y - 0.168], [x1 - 0.045, y - 0.15], [x1 - 0.07, y - 0.138], [x0 - 0.014, y - 0.138]]);
  pen.line(look.pale, 0.006, [x0 - 0.024, y - 0.16], [x1 - 0.07, y - 0.16]);
}

/** A round arch in a broken wall, `w` half the outer width; the light falls through it. */
function drawArch(pen: Pen, look: Look, w: number, h: number, jag: readonly number[], light: string) {
  const { ctx } = pen;
  const groove = lerpColor(look.stone, look.ink, 0.42);
  const r = w * 0.62;
  const spring = -h * 0.55;
  const top: Dot[] = jag.map((roll, i): Dot => {
    const u = i / (jag.length - 1);
    return [mix(-w, w, u), -h * (0.98 - 0.16 * Math.abs(u - 0.42)) + (roll - 0.5) * 0.12 + (i % 2 ? 0.03 : 0)];
  });
  const wall = (c: Ctx) => {
    c.moveTo(-w, 0);
    for (let i = 0; i < top.length; i++) {
      c.lineTo(...top[i]);
      if (i < top.length - 1) c.lineTo(top[i + 1][0], top[i][1]);
    }
    c.lineTo(w, 0);
    c.lineTo(r, 0);
    c.lineTo(r, spring);
    c.arc(0, spring, r, 0, Math.PI, true);
    c.lineTo(-r, 0);
    c.closePath();
  };
  // The inner side of the wall
  pen.form(lerpColor(look.shade, look.ink, 0.28), (c) => {
    c.moveTo(r + 0.002, 0);
    c.lineTo(r + 0.002, spring);
    c.arc(0, spring, r, 0, Math.PI, true);
    c.lineTo(-r, spring * 0.96);
    c.arc(-0.035, spring, r - 0.035, Math.PI, 0);
    c.lineTo(r - 0.05, 0);
    c.closePath();
  });
  pen.form(look.stone, wall);
  pen.clip(wall, () => {
    const course = 0.092;
    for (let k = 0; k * course < h * 1.1; k++) {
      const y = -k * course;
      pen.line(groove, 0.005, [-w, y], [w, y]);
      for (let i = -5; i <= 5; i++) {
        const x = (i + (k % 2 ? 0.5 : 0)) * 0.15;
        pen.line(groove, 0.005, [x, y], [x, y - course]);
        const roll = mod(i * 0.618 + k * 0.37, 1);
        if (roll < 0.3) pen.box(withAlpha(roll < 0.14 ? look.pale : look.shade, 0.6), x + 0.004, y - course + 0.004, 0.142, course - 0.008, 0, 0);
      }
    }
  });
  // Wedge stones around the opening
  const wedges = 11;
  for (let i = 0; i < wedges; i++) {
    const [a, b] = [Math.PI + (i / wedges) * Math.PI, Math.PI + ((i + 1) / wedges) * Math.PI];
    const out = r + (i === (wedges >> 1) ? 0.115 : 0.078);
    pen.poly(i % 2 ? look.stone : lerpColor(look.stone, look.pale, 0.4), [[Math.cos(a) * r, spring + Math.sin(a) * r], [Math.cos(a) * out, spring + Math.sin(a) * out], [Math.cos(b) * out, spring + Math.sin(b) * out], [Math.cos(b) * r, spring + Math.sin(b) * r]]);
  }
  for (const side of [-1, 1]) pen.box(look.stone, side < 0 ? -w - 0.012 : r - 0.018, spring - 0.012, w - r + 0.03, 0.034, 0);
  for (const [a, b, alpha] of [[-0.92, -0.1, 0.36], [0.04, 0.6, 0.28]]) {
    ctx.fillStyle = withAlpha(light, alpha);
    ctx.beginPath();
    ctx.moveTo(a * r, spring - Math.sqrt(1 - a * a) * r);
    ctx.lineTo(b * r, spring - Math.sqrt(1 - b * b) * r);
    ctx.lineTo(b * r + 0.3, 0.055);
    ctx.lineTo(a * r + 0.22, 0.055);
    ctx.fill();
  }
}

/** One block, seen a little from above, with a chipped corner */
function drawBlock(pen: Pen, look: Look, w: number, h: number, tone: number) {
  pen.poly(lerpColor(look.stone, look.ink, 0.04 + tone * 0.1), [[-w, 0], [-w, -h], [w * 0.62, -h], [w * 0.74, -h * 0.76], [w, -h * 0.7], [w, 0]]);
  pen.poly(lerpColor(look.stone, look.pale, 0.5), [[-w, -h], [-w * 0.8, -h * 1.26], [w * 0.7, -h * 1.26], [w * 0.62, -h]]);
  pen.line(lerpColor(look.stone, look.ink, 0.45), 0.005, [-w * 0.4, -h], [-w * 0.3, -h * 0.6], [-w * 0.46, -h * 0.3]);
}

// ── Plants ──────────────────────────────────────────────────────────────────

const IVY: readonly Dot[] = [[0, 0], [-0.4, 0.16], [-0.62, -0.22], [-0.36, -0.42], [-0.42, -0.82], [-0.14, -0.72], [0, -1.12], [0.14, -0.72], [0.42, -0.82], [0.36, -0.42], [0.62, -0.22], [0.4, 0.16]];

const drawIvyLeaf = (pen: Pen, look: Look, x: number, y: number, size: number, turn: number, color: string) =>
  pen.at(x, y, size, (p) => {
    p.poly(color, IVY, 0.09);
    p.line(lerpColor(color, look.pale, 0.42), 0.09, [0, 0], [0, -0.8]);
  }, turn);

/** A climber along the path. The first part always grows, the rest comes with `growth`. */
function drawVine(pen: Pen, look: Look, path: readonly Dot[], growth: number, size: number, roll: number, blooms = false) {
  const ribs = sweep(path.map(([x, y]) => [x, y, 0.01]));
  const to = 0.3 + growth * 0.7;
  pen.limb(lerpColor(look.bark, look.leaves[2], 0.45), 0.0055, ...Array.from({ length: 12 }, (_, i) => onBody(ribs, (i / 11) * to, Math.sin(i * 1.9 + roll * 9) * 0.6)));
  const long = path.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - path[i][0], y - path[i][1]), 0);
  const count = Math.max(4, Math.round((long / size) * 2.3));
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    if (t > to) break;
    const side = i % 2 ? 1 : -1;
    const jitter = mod(roll * 7 + i * 0.618, 1);
    if (jitter > 0.45 + growth * 0.55) continue;
    const [x, y] = onBody(ribs, t, side * (1.2 + jitter * 2));
    if (blooms && i % 4 === 1) {
      for (let k = 0; k < 5; k++) pen.disc(look.bloom, x + Math.cos(k * 1.257) * size * 0.34, y + Math.sin(k * 1.257) * size * 0.34, size * 0.28);
      pen.disc(look.gold, x, y, size * 0.2);
    } else drawIvyLeaf(pen, look, x, y, size * (0.72 + jitter * 0.42), side * (0.9 + jitter * 0.7) + Math.PI * (jitter > 0.8 ? 0.6 : 0), look.leaves[Math.floor(jitter * 7) % look.leaves.length]);
  }
}

function drawTuft(pen: Pen, look: Look, kind: number, color: string) {
  if (kind < 0.55) {
    for (const [dx, h] of [[-0.42, 0.6], [-0.2, 0.92], [0.02, 1.1], [0.24, 0.86], [0.46, 0.55]]) pen.blob(color, [[dx * 0.2 - 0.05, 0.04], [dx * 0.5 - 0.05, -h * 0.5], [dx, -h], [dx * 0.5 + 0.06, -h * 0.46], [dx * 0.2 + 0.05, 0.04]], 0.028);
  } else if (kind < 0.8) {
    // Fern
    for (const [dx, h] of [[-0.75, 0.62], [-0.32, 1], [0.32, 1], [0.75, 0.62]]) {
      const spine = (t: number): Dot => [dx * t, -h * Math.sin(t * 1.9) * 0.95];
      pen.line(lerpColor(color, look.ink, 0.4), 0.045, spine(0), spine(0.5), spine(1));
      for (let i = 1; i < 8; i++) {
        const [x, y] = spine(i / 8);
        for (const side of [-1, 1]) pen.disc(color, x + side * 0.09, y - 0.02, 0.12 * (1 - i / 11), 0.05, side * 0.6 + dx);
      }
    }
  } else {
    // Poppies
    for (const [dx, h] of [[-0.3, 0.8], [0.06, 1.12], [0.36, 0.7]]) {
      pen.line(color, 0.05, [dx * 0.3, 0], [dx * 0.8, -h * 0.5], [dx, -h]);
      pen.blob(look.bloom, [[dx - 0.2, -h - 0.16], [dx, -h - 0.24], [dx + 0.2, -h - 0.16], [dx + 0.12, -h + 0.06], [dx - 0.12, -h + 0.06]], 0.03);
      pen.disc(contrastingColor(look.bloom, [look.gold, look.ink], 1.4), dx, -h - 0.03, 0.06, 0.045);
    }
  }
}

/** A fig on a stump of wall, whose roots run down the stones and over the steps */
function drawFig(pen: Pen, look: Look, growth: number, rand: Rand) {
  const [roll, lean] = rolls(rand, 2);
  const h = 0.27;
  for (let k = 0; k < 3; k++) for (let i = -2; i <= 2; i++) {
    const x = (i + (k % 2 ? 0.5 : 0)) * 0.13;
    if (Math.abs(x) > 0.27 - k * 0.012) continue;
    pen.box(lerpColor(look.stone, mod(i * 0.618 + k * 0.4 + 0.2, 1) < 0.5 ? look.pale : look.shade, 0.4), x - 0.065, -(k + 1) * 0.09, 0.13, 0.09, 0.004);
  }
  const trunk = sweep([[0, -h + 0.01, 0.05], [0.03 * (lean - 0.5), -h - 0.12, 0.05], [0.06 * (lean - 0.3), -h - 0.27, 0.04]]);
  const roots = [[-1, -0.31, 0.075], [-0.62, -0.17, 0.05], [-0.2, -0.05, 0.085], [0.25, 0.09, 0.055], [0.62, 0.21, 0.08], [1, 0.33, 0.06]].map(([k, out, foot]) =>
    sweep([[k * 0.03, -h - 0.1, 0.022], [k * 0.105, -h + 0.005, 0.022], [out * 0.66 + 0.02 * Math.sin(k * 7), -h * 0.5, 0.016], [out * 0.82, -0.01, 0.014], [out, foot, 0.005]], 5),
  );
  pen.form(look.bark, (c) => {
    traceHull(c, trunk);
    for (const root of roots) traceHull(c, root);
  });
  for (const root of roots) pen.line(lerpColor(look.bark, look.pale, 0.3), 0.005, onBody(root, 0.12, -0.3), onBody(root, 0.4, -0.3), onBody(root, 0.8, -0.3));
  for (const v of [-0.4, 0.1, 0.5]) pen.line(lerpColor(look.bark, v < 0 ? look.pale : look.ink, 0.36), 0.006, onBody(trunk, 0.2, v), onBody(trunk, 0.5, v * 0.7), onBody(trunk, 0.9, v));
  const crown: Dot = [0.06 * (lean - 0.3), -h - 0.33];
  const boughs = [[-0.2, 0.06, 0.1], [0.2, 0.05, 0.1], [-0.12, -0.08, 0.11], [0.13, -0.09, 0.11], [0, -0.14, 0.12], [0.01, 0.01, 0.11]];
  for (const [dx, dy] of boughs) pen.limb(look.bark, 0.02, onBody(trunk, 0.9, 0), [crown[0] + dx * 0.5, crown[1] + dy * 0.5 + 0.04], [crown[0] + dx, crown[1] + dy]);
  boughs.forEach(([dx, dy, r], b) => {
    const [cx, cy] = [crown[0] + dx * (0.8 + growth * 0.3), crown[1] + dy * (0.8 + growth * 0.3)];
    const size = r * (0.74 + growth * 0.4);
    pen.ball(lerpColor(look.leaves[0], look.ink, 0.3), cx, cy, size, size * 0.8);
    for (let i = 0; i < 14; i++) {
      const a = i * 2.4 + b + roll * 6;
      const far = Math.sqrt((i + 0.6) / 14) * size;
      drawIvyLeaf(pen, look, cx + Math.cos(a) * far, cy + Math.sin(a) * far * 0.8 + 0.02, 0.044, Math.cos(a) * 1.2, look.leaves[(i + b) % look.leaves.length]);
    }
    if (b < 4) for (const [ox, oy] of [[-0.05, 0.03], [0.045, 0.045]]) pen.blob(look.fig, [[cx + ox, cy + oy], [cx + ox + 0.014, cy + oy + 0.026], [cx + ox, cy + oy + 0.037], [cx + ox - 0.014, cy + oy + 0.026]], 0.004);
  });
}

// ── Statues ─────────────────────────────────────────────────────────────────

/** On a plinth, about 0.62 high. The robes keep a trace of their old paint. */
function drawStatue(pen: Pen, look: Look, kind: number, paint: string, rand: Rand) {
  const skin = lerpColor(look.stone, look.pale, 0.45);
  const robe = lerpColor(look.stone, paint, 0.52);
  const fold = lerpColor(robe, look.ink, 0.42);
  const [birdSide] = rolls(rand, 1);
  pen.box(look.stone, -0.125, -0.03, 0.25, 0.03, 0);
  pen.box(look.stone, -0.105, -0.17, 0.21, 0.14, 0);
  pen.box(look.shade, -0.078, -0.145, 0.156, 0.09, 0, 0.003);
  pen.box(look.stone, -0.125, -0.2, 0.25, 0.032, 0);
  const bird = (x: number, y: number) =>
    pen.at(x, y, 0.07, (p) => {
      p.poly(look.pale, [[-0.4, -0.3], [-0.95, -0.26], [-0.4, -0.1]], 0.05);
      p.blob(look.pale, [[-0.5, -0.2], [-0.2, -0.48], [0.14, -0.74], [0.4, -0.64], [0.4, -0.36], [0.16, -0.06], [-0.2, -0.02]], 0.05);
      p.poly(look.gold, [[0.42, -0.6], [0.68, -0.5], [0.42, -0.44]], 0.04);
      p.disc(look.ink, 0.26, -0.55, 0.055);
    }, 0, birdSide < 0.5);
  if (kind === 2) {
    // A lion with crossed paws
    pen.limb(robe, 0.02, [-0.12, -0.25], [-0.19, -0.3], [-0.17, -0.4], [-0.21, -0.43]);
    pen.blob(robe, [[-0.15, -0.2], [-0.15, -0.32], [-0.06, -0.37], [0.06, -0.35], [0.1, -0.2]]);
    pen.blob(robe, [[-0.02, -0.2], [0, -0.24], [0.16, -0.235], [0.18, -0.2]]);
    const mane = lerpColor(look.stone, look.ink, 0.34);
    pen.form(mane, (c) => {
      for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * TAU;
        const r = i % 2 ? 0.098 : 0.12;
        c.lineTo(0.065 + Math.cos(a) * r, -0.4 + Math.sin(a) * r);
      }
    });
    pen.ball(skin, 0.075, -0.395, 0.066, 0.07);
    for (const side of [-1, 1]) {
      pen.disc(look.ink, 0.075 + side * 0.026, -0.41, 0.0085);
      pen.line(fold, 0.006, [0.075, -0.37], [0.075 + side * 0.02, -0.358], [0.075 + side * 0.036, -0.366]);
    }
    pen.disc(fold, 0.075, -0.382, 0.013, 0.009);
    bird(-0.07, -0.365);
    return;
  }
  const y = -0.2;
  if (kind === 0) {
    // She carries a jar on her shoulder.
    pen.blob(robe, [[-0.075, y], [-0.07, y - 0.12], [-0.04, y - 0.21], [-0.058, y - 0.3], [0, y - 0.325], [0.056, y - 0.3], [0.042, y - 0.21], [0.075, y - 0.12], [0.085, y]]);
    for (const [a, b] of [[-0.045, -0.02], [-0.012, 0.002], [0.022, 0.02], [0.056, 0.032]]) pen.line(fold, 0.006, [a, y - 0.008], [a * 0.9, y - 0.11], [b, y - 0.2]);
    pen.line(look.gold, 0.011, [-0.042, y - 0.21], [0, y - 0.2], [0.042, y - 0.21]);
    pen.box(skin, -0.017, y - 0.36, 0.034, 0.05, 0);
    pen.ball(lerpColor(look.stone, look.ink, 0.4), -0.008, y - 0.405, 0.047, 0.05);
    pen.ball(skin, 0.004, y - 0.395, 0.036, 0.043);
    pen.ball(lerpColor(look.stone, look.ink, 0.4), -0.045, y - 0.425, 0.022);
    pen.limb(skin, 0.026, [-0.05, y - 0.29], [-0.078, y - 0.22], [-0.05, y - 0.16]);
    pen.blob(lerpColor(look.stone, look.gold, 0.3), [[0.05, y - 0.33], [0.05, y - 0.4], [0.082, y - 0.44], [0.076, y - 0.475], [0.128, y - 0.475], [0.122, y - 0.44], [0.152, y - 0.4], [0.13, y - 0.33], [0.09, y - 0.31]]);
    pen.limb(skin, 0.026, [0.05, y - 0.29], [0.115, y - 0.25], [0.118, y - 0.35]);
  } else {
    // A thinker with a scroll
    pen.blob(skin, [[-0.05, y - 0.2], [-0.066, y - 0.31], [0, y - 0.335], [0.066, y - 0.31], [0.05, y - 0.2]]);
    pen.blob(robe, [[-0.085, y], [-0.085, y - 0.14], [-0.07, y - 0.31], [-0.03, y - 0.325], [0.02, y - 0.24], [0.066, y - 0.2], [0.08, y - 0.1], [0.085, y]]);
    for (const [a, b] of [[-0.055, -0.04], [-0.018, 0], [0.02, 0.034], [0.056, 0.055]]) pen.line(fold, 0.006, [a, y - 0.008], [a, y - 0.1], [b, y - 0.19]);
    pen.line(fold, 0.007, [-0.052, y - 0.3], [0.0, y - 0.21], [0.066, y - 0.17]);
    const beard = lerpColor(look.stone, look.ink, 0.4);
    pen.ball(beard, 0, y - 0.405, 0.05, 0.052);
    pen.ball(skin, 0.004, y - 0.395, 0.037, 0.043);
    pen.blob(beard, [[-0.032, y - 0.385], [0, y - 0.375], [0.04, y - 0.385], [0.03, y - 0.34], [0.002, y - 0.315], [-0.024, y - 0.34]]);
    pen.limb(skin, 0.027, [0.06, y - 0.29], [0.1, y - 0.22], [0.06, y - 0.17]);
    pen.box(look.pale, 0.02, y - 0.21, 0.085, 0.032, 0.012);
  }
  for (const x of [-0.008, 0.022]) pen.disc(look.ink, x, y - 0.4, 0.0055);
  bird(kind ? 0.002 : -0.01, y - 0.445);
}

// ── Visitors ────────────────────────────────────────────────────────────────

/** Stands on y = 0, about one unit long, and looks to the right */
function drawGoat(pen: Pen, look: Look, coat: string, patch: string, eats: boolean) {
  const horn = lerpColor(look.gold, look.ink, 0.4);
  const hoof = lerpColor(coat, look.ink, 0.7);
  for (const [x, foot, tone] of [[-0.3, -0.34, 0.26], [0.2, 0.24, 0.26], [-0.2, -0.18, 0], [0.12, 0.1, 0]]) {
    pen.limb(lerpColor(coat, look.ink, tone), 0.075, [x, -0.42], [mix(x, foot, 0.4), -0.2], [foot, -0.05]);
    pen.box(hoof, foot - 0.045, -0.06, 0.09, 0.06, 0.01, 0.01);
  }
  pen.blob(coat, [[-0.42, -0.72], [-0.52, -0.84], [-0.4, -0.8], [-0.34, -0.7]]);
  const body: Dot[] = [[-0.42, -0.52], [-0.38, -0.72], [-0.1, -0.72], [0.2, -0.78], [0.32, -0.6], [0.2, -0.38], [-0.1, -0.32], [-0.34, -0.36]];
  pen.blob(coat, body);
  pen.clip((c) => through(c, body, true), () => pen.disc(patch, -0.16, -0.62, 0.17, 0.13, 0.3));
  for (const x of [-0.22, -0.08, 0.06]) pen.line(lerpColor(coat, look.ink, 0.3), 0.014, [x, -0.36], [x + 0.02, -0.29]);
  pen.at(eats ? 0.32 : 0.36, eats ? -0.54 : -0.86, 1, (p) => {
    if (!eats) p.blob(coat, [[-0.2, 0.26], [-0.16, 0], [0, -0.06], [0.08, 0.06], [0, 0.32]]);
    for (const dx of [-0.05, 0.02]) p.limb(horn, 0.045, [dx, -0.1], [dx - 0.03, -0.3], [dx - 0.17, -0.4]);
    p.blob(coat, [[-0.14, 0.02], [-0.08, -0.13], [0.08, -0.12], [0.27, 0.04], [0.28, 0.13], [0.16, 0.16], [-0.02, 0.13]]);
    p.blob(patch, [[-0.12, -0.05], [-0.26, 0.02], [-0.28, 0.1], [-0.12, 0.06]]);
    p.disc(look.gold, 0.055, -0.03, 0.034);
    p.disc(look.ink, 0.055, -0.03, 0.03, 0.013);
    p.disc(lerpColor(coat, look.ink, 0.75), 0.25, 0.07, 0.018);
    p.blob(lerpColor(coat, look.pale, 0.4), [[0.08, 0.14], [0.16, 0.14], [0.13, 0.3]], 0.012);
    if (eats) for (const side of [-1, 1]) p.line(look.leaves[1], 0.035, [0.26, 0.1], [0.34, 0.1 + side * 0.09]);
  }, eats ? 0.7 : 0);
}

/** Sits in front of an easel, about one unit wide */
function drawPainter(pen: Pen, look: Look, skin: string, smock: string, hat: string, scarf: string) {
  const wood = lerpColor(look.bark, look.pale, 0.2);
  for (const [a, b] of [[0.34, 0.24], [0.5, 0.54], [0.7, 0.8]]) pen.limb(wood, 0.026, [a + (0.5 - a) * 0.3, -0.98], [b, 0]);
  pen.box(look.pale, 0.24, -0.88, 0.54, 0.46, 0);
  pen.box(lerpColor(look.behind, look.pale, 0.3), 0.27, -0.85, 0.48, 0.4, 0, 0);
  // On the canvas: one column, already finished
  pen.box(look.stone, 0.45, -0.78, 0.1, 0.33, 0, 0.012);
  pen.box(look.stone, 0.41, -0.81, 0.18, 0.05, 0, 0.012);
  pen.disc(look.leaves[0], 0.62, -0.5, 0.08, 0.06);
  pen.disc(look.gold, 0.66, -0.76, 0.04);
  pen.box(wood, 0.2, -0.42, 0.62, 0.035, 0);
  for (const side of [-1, 1]) pen.limb(wood, 0.03, [-0.28 + side * 0.08, -0.32], [-0.28 + side * 0.15, 0]);
  pen.box(wood, -0.44, -0.34, 0.32, 0.045, 0);
  const trousers = contrastingColor(smock, [look.ink, look.pale], 1.5);
  pen.limb(trousers, 0.12, [-0.26, -0.38], [-0.02, -0.38], [0.02, -0.08]);
  pen.blob(look.bark, [[-0.05, -0.08], [0.08, -0.08], [0.17, 0], [-0.06, 0]]);
  pen.blob(smock, [[-0.42, -0.34], [-0.42, -0.6], [-0.32, -0.76], [-0.14, -0.76], [-0.08, -0.56], [-0.1, -0.34]]);
  pen.blob(scarf, [[-0.33, -0.77], [-0.12, -0.77], [-0.12, -0.7], [-0.33, -0.7]]);
  pen.ball(contrastingColor(skin, [look.bark, look.ink, look.pale], 1.6), -0.25, -0.9, 0.125, 0.12);
  pen.ball(skin, -0.2, -0.88, 0.1, 0.11);
  pen.disc(look.ink, -0.155, -0.89, 0.016);
  pen.ball(hat, -0.22, -0.975, 0.24, 0.045);
  pen.blob(hat, [[-0.35, -0.98], [-0.32, -1.09], [-0.12, -1.09], [-0.09, -0.98]]);
  pen.line(scarf, 0.028, [-0.34, -1], [-0.22, -0.985], [-0.1, -1]);
  pen.limb(smock, 0.085, [-0.24, -0.66], [-0.06, -0.54], [0.1, -0.62]);
  pen.ball(skin, 0.12, -0.63, 0.04);
  pen.line(wood, 0.022, [0.06, -0.62], [0.34, -0.68]);
  pen.disc(look.red, 0.35, -0.685, 0.026);
  pen.ball(wood, -0.02, -0.44, 0.13, 0.06, -0.2);
  [look.red, look.gold, look.leaves[0]].forEach((color, i) => pen.disc(color, -0.09 + i * 0.06, -0.45 - i * 0.012, 0.022));
}

/** Rests on a drum with a book, about one unit high */
function drawReader(pen: Pen, look: Look, skin: string, coat: string, book: string) {
  pen.box(look.stone, -0.34, -0.32, 0.56, 0.32, 0.01);
  for (const x of [-0.24, -0.12, 0, 0.12]) pen.line(lerpColor(look.stone, look.ink, 0.42), 0.02, [x, -0.3], [x, -0.02]);
  const legs = contrastingColor(coat, [look.ink, look.pale], 1.5);
  pen.limb(legs, 0.12, [-0.1, -0.4], [0.18, -0.4], [0.22, -0.06]);
  pen.blob(look.bark, [[0.15, -0.07], [0.28, -0.07], [0.38, 0], [0.14, 0]]);
  pen.blob(coat, [[-0.24, -0.34], [-0.25, -0.62], [-0.14, -0.78], [0.02, -0.76], [0.06, -0.54], [0.06, -0.34]]);
  const hair = contrastingColor(skin, [look.bark, look.ink, look.pale], 1.7);
  pen.ball(hair, -0.08, -0.9, 0.13, 0.13);
  pen.ball(skin, -0.03, -0.88, 0.1, 0.105);
  pen.ball(hair, -0.19, -0.98, 0.06);
  pen.disc(look.ink, 0.02, -0.88, 0.015);
  pen.limb(coat, 0.085, [-0.1, -0.68], [0.04, -0.52], [0.18, -0.56]);
  pen.poly(book, [[0.13, -0.7], [0.26, -0.64], [0.4, -0.72], [0.4, -0.52], [0.26, -0.45], [0.13, -0.5]]);
  pen.poly(look.pale, [[0.15, -0.71], [0.26, -0.66], [0.38, -0.73], [0.38, -0.69], [0.26, -0.62], [0.15, -0.67]], 0.01);
  pen.ball(skin, 0.18, -0.55, 0.035);
}

function drawTortoise(pen: Pen, look: Look, shell: string) {
  const skin = lerpColor(look.leaves[1], look.pale, 0.35);
  for (const x of [-0.26, 0.22]) pen.box(skin, x - 0.07, -0.16, 0.14, 0.16, 0.04);
  pen.limb(skin, 0.11, [0.34, -0.2], [0.5, -0.34]);
  pen.ball(skin, 0.55, -0.37, 0.1, 0.085);
  pen.disc(look.ink, 0.59, -0.39, 0.022);
  const dome = (c: Ctx) => {
    c.moveTo(-0.46, -0.14);
    c.bezierCurveTo(-0.42, -0.62, 0.34, -0.62, 0.42, -0.14);
    c.closePath();
  };
  pen.form(shell, dome);
  pen.clip(dome, () => {
    for (const x of [-0.26, 0, 0.24]) pen.poly(lerpColor(shell, look.pale, 0.36), [[x - 0.1, -0.24], [x - 0.06, -0.4], [x + 0.05, -0.4], [x + 0.09, -0.24]], 0.02);
  });
}

type Piece = 'gate' | 'arch' | 'broken' | 'statue' | 'fig' | 'single';
const SPACE: Record<Piece, number> = { gate: 0.5, arch: 0.47, broken: 0.56, statue: 0.27, fig: 0.45, single: 0.22 };
const WALKS: readonly (readonly Piece[])[] = [
  ['gate', 'statue', 'broken', 'arch', 'single', 'fig'],
  ['arch', 'single', 'fig', 'statue', 'gate', 'broken'],
  ['broken', 'arch', 'statue', 'fig', 'gate', 'single'],
];
const WALK_LENGTH = Object.values(SPACE).reduce((sum, w) => sum + w, 0);

// scheme-mode: semantic — sky and hills from the background, pale stone, plants by hue, old paint and clothes from the strong colours
export const overgrownColumnRuins: PatternGenerator = {
  name: 'overgrown-column-ruins',
  displayName: 'Overgrown Column Ruins',
  description:
    'Temple ruins that plants have taken back: Doric, Ionic and Corinthian columns, broken shafts, arches with falling light, statues with birds, fig roots over the steps and ivy, goats, a tortoise and a painter at an easel. Ancient, archaeology.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ruinSize = getParam(options, paramDefs, 'ruinSize');
    const growth = getParam(options, paramDefs, 'growth');
    const visitors = getParam(options, paramDefs, 'visitors');
    // Ruins shrink more slowly than the slider grows, so capitals and leaves stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.8, 0.42, 0.62] : [0.16, 0.5, 0.32]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const paint = paintBox(brights, bg);
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const stone = lerpColor(lerpColor(pale, gold, 0.14), ink, night ? 0.16 : 0.08);
    const deepen = (color: string, ratio: number) => {
      let deep = color;
      for (let i = 0; i < 8 && contrastRatio(deep, stone) < ratio; i++) deep = lerpColor(deep, ink, 0.1);
      return deep;
    };
    const sky = deepen(lerpColor(bg, single ? ink : blue, night ? (single ? 0 : 0.34) : single ? 0.34 : 0.44), 1.65);
    const hill = deepen(lerpColor(lerpColor(green, sky, 0.36), ink, 0.08), 2.1);
    const warm = hasWarmth(fgColors) && !single;
    const leafy = contrastingColor(stone, [green, lerpColor(green, ink, 0.35), ink], 1.9);
    const look: Look = {
      ink,
      pale,
      stone,
      shade: lerpColor(stone, lerpColor(ink, blue, 0.4), 0.3),
      inside: lerpColor(stone, pale, 0.75),
      leaves: [leafy, lerpColor(leafy, gold, 0.26), lerpColor(leafy, ink, 0.26), lerpColor(leafy, pale, 0.16)],
      bark: lerpColor(lerpColor(red, gold, 0.55), ink, 0.42),
      bloom: contrastingColor(leafy, [red, nearestHue(brights, 320), pale], 1.35),
      fig: contrastingColor(leafy, [nearestHue(brights, 300), red, gold, pale], 1.18),
      gold,
      red,
      behind: sky,
      brights,
      skins: warm ? ['#8a573a', '#d39a70', '#6b4027', '#efc19a'] : [0.86, 0.56, 0.72].map((by) => lerpColor(ink, pale, by)),
    };
    const [mirror, slide, sunRoll, waveRoll, firstOrder, firstVisitor] = rolls(place(0), 6);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0038);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const small = unit < 240;
    // Terraces hang from the upper edge, so the first one always stands before the sky.
    const PITCH = 1.02;
    const FLOOR = -halfY + 0.86;
    const topRow = 0;
    const lastRow = Math.ceil((halfY + 0.95 - FLOOR) / PITCH);
    const light = lerpColor(gold, pale, 0.6);

    // Sky
    const horizon = FLOOR - 0.2;
    const [sunX, sunY] = [(sunRoll - 0.5) * halfX * 1.1, horizon - 0.36];
    for (const [r, alpha] of [[0.3, 0.12], [0.2, 0.2]]) pen.disc(withAlpha(light, alpha), sunX, sunY, r);
    pen.disc(lerpColor(gold, pale, 0.42), sunX, sunY, 0.1);
    for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX + 0.5; i++) {
      for (let k = 0; -halfY + k * 0.22 < horizon - 0.2; k++) {
        const [u, v, size, keep] = rolls(place(1, i, k), 4);
        if (keep > 0.6) continue;
        const [x, y, s] = [(i + u) * 0.5, -halfY + (k + v) * 0.22, 0.08 + size * 0.08];
        pen.form(lerpColor(sky, pale, night ? 0.12 : 0.34), (c) => {
          for (const [dx, dy, rx, ry] of [[0, 0, 1.2, 0.18], [-0.35, -0.16, 0.5, 0.28], [0.25, -0.24, 0.45, 0.32]]) {
            c.moveTo(x + (dx + rx) * s, y + dy * s);
            c.ellipse(x + dx * s, y + dy * s, rx * s, ry * s, 0, 0, TAU);
          }
        }, 0);
      }
    }

    // Swallows, or whoever else is up there
    for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX + 0.5; i++) {
      const [u, v, keep, tilt] = rolls(place(8, i), 4);
      if (keep > 0.6) continue;
      const [x, y] = [(i + u) * 0.5, -halfY + 0.05 + v * 0.13];
      pen.at(x, y, 0.045, (p) => {
        p.blob(look.ink, [[0.5, 0], [0.1, -0.12], [-0.5, -0.04], [0.1, 0.1]], 0);
        p.blob(look.ink, [[0.16, -0.04], [-0.12, -0.7], [-0.42, -0.86], [-0.14, -0.06]], 0);
        p.blob(look.ink, [[0.16, 0.02], [0.04, 0.5], [-0.14, 0.72], [-0.12, 0.04]], 0);
      }, (tilt - 0.5) * 0.8);
    }

    const land = (crest: (x: number) => number, color: string, down: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-halfX - 0.05, down);
      for (let x = -halfX - 0.05; x < halfX + 0.08; x += 0.03) ctx.lineTo(x, crest(x));
      ctx.lineTo(halfX + 0.08, down);
      ctx.fill();
    };

    for (let row = topRow; row <= lastRow; row++) {
      const floor = FLOOR + row * PITCH;
      const [walkSlide, walkRoll, wave] = rolls(place(2, row), 3);
      const crest = (x: number) => floor - 0.2 - 0.04 * Math.sin(x * 2.3 + (wave + waveRoll) * TAU) - 0.02 * Math.sin(x * 5.3 + wave * 9);
      const slope = lerpColor(hill, row % 2 ? ink : sky, row === topRow ? 0 : 0.08);
      if (row > topRow) {
        // The bank below the steps of the terrace above
        ctx.fillStyle = lerpColor(slope, ink, 0.1);
        ctx.fillRect(-halfX, floor - PITCH + 0.13, halfX * 2, PITCH);
      } else land((x) => crest(x + 3) - 0.075, lerpColor(hill, sky, 0.6), floor + 0.1);
      // Cypresses, bushes and a far temple
      for (let i = Math.floor(-halfX / 0.13) - 1; i * 0.13 < halfX + 0.13; i++) {
        const [u, kind, size, tone] = rolls(place(3, row, i), 4);
        if (kind > 0.72) continue;
        const x = (i + u) * 0.13;
        const y = crest(x) + 0.02;
        const color = lerpColor(lerpColor(leafy, slope, 0.5), tone < 0.5 ? ink : sky, 0.16);
        if (kind < 0.32) pen.blob(color, [[x, y - 0.17 - size * 0.08], [x + 0.022, y - 0.08], [x + 0.018, y], [x - 0.018, y], [x - 0.022, y - 0.08]], 0.003);
        else if (kind < 0.6) pen.blob(color, [[x - 0.06, y], [x - 0.045, y - 0.05 - size * 0.03], [x, y - 0.075], [x + 0.05, y - 0.05], [x + 0.06, y]], 0.003);
        else if (row === topRow) {
          const far = lerpColor(stone, sky, 0.36);
          for (let k = 0; k < 4; k++) pen.box(far, x - 0.05 + k * 0.029, y - 0.07, 0.013, 0.08, 0, 0.002);
          pen.box(far, x - 0.06, y - 0.083, 0.125, 0.014, 0, 0.002);
          if (tone < 0.6) pen.poly(far, [[x - 0.064, y - 0.084], [x + 0.002, y - 0.115], [x + 0.068, y - 0.084]], 0.002);
        }
      }
      land(crest, slope, floor + 0.02);

      // Three steps, broken here and there
      const steps = [0.03, 0.066, 0.106];
      const crack = 0.24;
      ctx.fillStyle = lerpColor(slope, ink, 0.14);
      ctx.fillRect(-halfX, floor, halfX * 2, 0.18);
      steps.forEach((y, k) => {
        const h = 0.038;
        for (let i = Math.floor(-halfX / crack) - 1; i * crack < halfX + crack; i++) {
          const [u, tone, gone] = rolls(place(4, row, i, k), 3);
          const [next] = rolls(place(4, row, i + 1, k), 1);
          const [x0, x1] = [(i + u * 0.5) * crack, (i + 1 + next * 0.5) * crack];
          const sink = gone > 0.86 ? 0.014 : 0;
          pen.poly(lerpColor(stone, tone < 0.5 ? look.shade : pale, 0.1 + tone * 0.26), [[x0, floor + y - h + sink], [x1 - (gone > 0.7 ? 0.022 : 0), floor + y - h + sink], [x1, floor + y - h * 0.5 + sink], [x1, floor + y], [x0, floor + y]]);
          pen.line(withAlpha(pale, 0.8), 0.004, [x0 + 0.006, floor + y - h + 0.005 + sink], [x1 - 0.028, floor + y - h + 0.005 + sink]);
        }
      });

      // The walk of ruins
      const walk = pick(WALKS, walkRoll);
      const from = (slide + walkSlide) * WALK_LENGTH;
      const starts: number[] = [];
      walk.reduce((x, piece) => (starts.push(x), x + SPACE[piece]), 0);
      const front: (() => void)[] = [];
      for (let lap = Math.floor((-halfX - from) / WALK_LENGTH) - 1; lap * WALK_LENGTH + from < halfX + 0.5; lap++) {
        walk.forEach((piece, i) => {
          const x = lap * WALK_LENGTH + from + starts[i] + SPACE[piece] / 2;
          if (Math.abs(x) > halfX + 0.5) return;
          const own = place(5, row, lap, i);
          const [a, b, c, d, e] = rolls(own, 5);
          const jag = rolls(own, 7);
          const order = mod(Math.floor(firstOrder * 3) + i + lap + row, 3);
          const flip = piece !== 'arch' && a < 0.5;
          const high = 0.66 * ruinSize;
          const leaf = small ? 0.044 : 0.036;
          const paint = pick(withoutColor(brights, green), b);
          pen.at(x, floor - 0.004, ruinSize, (p) => {
            const tall = high / ruinSize;
            if (piece === 'gate') {
              const gap = 0.155;
              for (const side of [-1, 1]) p.at(side * gap, 0, tall, (q) => drawColumn(q, look, order), 0, false, 0.0055);
              drawBeam(p, look, -gap - 0.1, gap + 0.12, -tall, order, jag);
              drawVine(p, look, [[-gap + 0.05, 0.01], [-gap - 0.04, -0.14], [-gap + 0.04, -0.3], [-gap - 0.03, -0.45], [-gap + 0.05, -0.62], [-gap + 0.02, -0.76]], growth, leaf, c);
              drawVine(p, look, [[gap + 0.06, -tall - 0.1], [gap - 0.04, -tall - 0.02], [gap - 0.06, -0.52], [gap - 0.05, -0.4]], growth, leaf, d, true);
              drawVine(p, look, [[-0.04, -tall - 0.15], [0, -tall - 0.03], [-0.01, -0.5]], growth, leaf * 0.9, e);
            } else if (piece === 'arch') {
              drawArch(p, look, 0.215, tall * 0.98, jag, light);
              drawVine(p, look, [[-0.2, 0.01], [-0.15, -0.16], [-0.19, -0.32], [-0.12, -0.46], [-0.02, -0.54], [0.1, -0.52]], growth, leaf, c);
              drawVine(p, look, [[0.17, -0.62], [0.2, -0.46], [0.15, -0.3], [0.18, -0.16]], growth, leaf, d, true);
            } else if (piece === 'broken') {
              const cut = 0.42 + b * 0.2;
              p.at(-0.13, 0, tall, (q) => drawBroken(q, look, order, cut, jag, 1), 0, false, 0.0055);
              drawVine(p, look, [[-0.07, 0.012], [-0.17, -0.08], [-0.1, -0.19], [-0.16, -tall * cut * 0.9], [-0.1, -tall * cut - 0.05]], growth, leaf, c);
              drawVine(p, look, [[0.24, 0.02], [0.17, -0.06], [0.12, -0.12], [0.04, -0.08], [-0.02, 0.01]], growth, leaf * 0.9, d);
            } else if (piece === 'statue') {
              drawStatue(p, look, Math.floor(b * 3), paint, own);
              drawVine(p, look, [[0.1, 0.01], [0.06, -0.08], [0.115, -0.15], [0.02, -0.19], [-0.07, -0.22]], growth, leaf * 0.86, d);
            } else if (piece === 'fig') p.at(0, 0, 0.86, (q) => drawFig(q, look, growth, own));
            else {
              p.at(0, 0, tall * 1.04, (q) => drawColumn(q, look, order), 0, false, 0.0055);
              drawVine(p, look, [[0.07, 0.01], [-0.05, -0.12], [0.05, -0.26], [-0.04, -0.4], [0.05, -0.54], [0.03, -0.66]], growth, leaf, c, true);
              // A nest on the capital
              const nest = -tall * 1.04;
              for (const side of [-1, 1]) p.line(look.bark, 0.012, [side * 0.09, nest - 0.03], [0, nest - 0.006], [-side * 0.07, nest - 0.034]);
              p.blob(look.bark, [[-0.085, nest - 0.034], [-0.06, nest], [0.06, nest], [0.085, nest - 0.034], [0, nest - 0.02]]);
              p.at(0.01, nest - 0.022, 0.115, (q) => {
                q.blob(look.pale, [[-0.6, -0.12], [-0.34, -0.44], [0.1, -0.5], [0.3, -0.2], [0, 0]], 0.03);
                q.poly(look.ink, [[-0.4, -0.3], [-0.82, -0.12], [-0.4, -0.06]], 0);
                q.limb(look.pale, 0.12, [0.16, -0.36], [0.3, -0.62], [0.24, -0.86]);
                q.ball(look.pale, 0.28, -0.92, 0.12, 0.1, 0, 0.03);
                q.poly(look.red, [[0.36, -0.98], [0.8, -0.86], [0.36, -0.84]], 0.025);
                q.disc(look.ink, 0.3, -0.94, 0.026);
              });
            }
          }, 0, flip);
        });
      }

      // Blocks, tufts and visitors in front
      const cell = 0.115;
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
        const [u, kind, size, tone, drop] = rolls(place(6, row, i), 5);
        if (kind > 0.25 + growth * 0.75) continue;
        const color = look.leaves[Math.floor(tone * 4)];
        front.push(() => pen.at((i + u) * cell, floor + 0.034 + Math.floor(drop * 3) * 0.038, 0.045 + size * 0.03, (p) => drawTuft(p, look, mod(kind * 7, 1), color), 0, false, 0.05));
      }
      const post = 0.42;
      for (let i = Math.floor(-halfX / post) - 1; i * post < halfX + post; i++) {
        const [u, come, tone, second, side, skinRoll] = rolls(place(7, row, i), 6);
        const x = (i + 0.3 + u * 0.4) * post;
        const y = floor + 0.105;
        const who = mod(Math.floor(firstVisitor * 5) + i * 2 + row, 5);
        const skin = pick(look.skins, skinRoll);
        const wear = contrastingColor(skin, [pick(brights, tone), pale, ink], 1.55);
        const [w, h] = [0.075 + second * 0.03, 0.05 + tone * 0.02];
        const there = come < visitors;
        const goat = contrastingColor(stone, [[lerpColor(red, gold, 0.45), ink, lerpColor(gold, ink, 0.3)][Math.floor(second * 3)], ink], 1.5);
        front.push(() => {
          if (!there) {
            pen.at(x, y, 1, (p) => drawBlock(p, look, w, h, tone), 0, side < 0.5);
            return;
          }
          if (who === 0) pen.at(x, y, 0.21, (p) => drawPainter(p, look, skin, wear, contrastingColor(wear, [gold, pale, ink], 1.4), contrastingColor(wear, [red, pale, gold], 1.5)), 0, side < 0.5, 0.018);
          else if (who === 3) pen.at(x, y, 0.19, (p) => drawReader(p, look, skin, wear, contrastingColor(wear, [red, gold, pale], 1.4)), 0, side < 0.5, 0.019);
          else if (who === 4) pen.at(x, y, 0.13, (p) => drawTortoise(p, look, lerpColor(gold, look.bark, 0.45)), 0, side < 0.5, 0.026);
          else {
            pen.at(x, y, 1, (p) => drawBlock(p, look, w, h, tone), 0, side < 0.5);
            pen.at(x, y - h * 1.1, 0.165, (p) => drawGoat(p, look, goat, lerpColor(goat, pale, 0.55), second < 0.5), 0, side < 0.5, 0.022);
          }
        });
      }
      for (const draw of front) draw();
    }
    ctx.restore();
  },
};
