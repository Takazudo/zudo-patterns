import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crocSize', label: 'Crocodile Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'disguise', label: 'Disguise (bold to log-like)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** The river runs in chevrons: every second column of logs leans the other way. */
const COLUMN = 0.7;
const ROW = 0.215;
const LEAN = 0.3;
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
    readonly rim = 0.008,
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
      ctx.strokeStyle = lerpColor(color, this.ink, 0.78);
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
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.78), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

interface Look {
  ink: string;
  pale: string;
  water: string;
  foam: string;
  green: string;
  gold: string;
  red: string;
  tooth: string;
  brights: string[];
  skins: string[];
}

// ── Bodies on a spine. One unit is the length of a crocodile or a log. ──────

type Stop = readonly [x: number, y: number, half: number];
interface Rib {
  x: number;
  y: number;
  tx: number;
  ty: number;
  w: number;
}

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

/** Point on a body: `t` from 0 to 1 along it, `v` from -1 to 1 across it */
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

/** The water parts around a body: broken rings that follow its outline. */
function drawRings(pen: Pen, look: Look, ribs: readonly Rib[], phase: number) {
  const { ctx, pixel } = pen;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const line = Math.max(0.011, 1.1 / pixel);
  const rings: [number, number, readonly number[]][] = [
    [0.18, 0.4, [0.34, 0.09, 0.1, 0.13]],
    [0.115, 0.7, [0.5, 0.07, 0.16, 0.1]],
    [0.052, 1, []],
  ];
  for (const [grow, by, dash] of rings) {
    ctx.beginPath();
    traceHull(ctx, ribs);
    // The inner edge of each ring is water again.
    ctx.lineDashOffset = phase;
    ctx.setLineDash([...dash]);
    ctx.lineWidth = grow + line * 2;
    ctx.strokeStyle = lerpColor(look.water, look.foam, by * 0.62);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = grow;
    ctx.strokeStyle = lerpColor(look.water, look.ink, by * 0.13);
    ctx.stroke();
  }
}

/** All rings go down first, so no ring runs over a neighbour. */
type Pass = 'rings' | 'body';

interface Skin {
  body: string;
  /** Moss and small leaves on the back, 0 to 1 */
  cover: number;
}

/** Things that grow or lie on logs, and on crocodiles that want to look like logs */
function drawCover(pen: Pen, look: Look, ribs: readonly Rib[], rand: Rand, from: number, to: number, amount: number) {
  for (let i = 0; i < 4; i++) {
    const [u, v, kind, size, turn] = rolls(rand, 5);
    if ((i + 0.5) / 4 > amount) continue;
    const [x, y] = onBody(ribs, mix(from, to, (i * 0.31 + u * 0.24 + 0.1) % 1), (v - 0.5) * 1.1);
    if (kind < 0.5) {
      const r = 0.032 + size * 0.022;
      pen.blob(look.green, Array.from({ length: 7 }, (_, k): Dot => {
        const angle = (k / 7) * TAU + turn;
        const far = r * (k % 2 ? 0.8 : 1.15);
        return [x + Math.cos(angle) * far * 1.5, y + Math.sin(angle) * far * 0.8];
      }), 0.004);
      for (const [dx, dy] of [[-0.02, -0.008], [0.012, 0.006], [0.026, -0.01]]) pen.disc(lerpColor(look.green, look.pale, 0.4), x + dx, y + dy, 0.005);
    } else if (kind < 0.75) {
      const cap = pick(look.brights, turn);
      for (const [dx, dy, r] of [[0, 0, 0.026], [0.036, 0.012, 0.018]]) {
        pen.ball(cap, x + dx, y + dy, r, r * 0.92, 0, 0.004);
        pen.disc(lerpColor(cap, look.pale, 0.7), x + dx - r * 0.3, y + dy - r * 0.3, r * 0.25);
        pen.disc(lerpColor(cap, look.pale, 0.7), x + dx + r * 0.35, y + dy + r * 0.2, r * 0.18);
      }
    } else {
      pen.at(x, y, 0.05, (p) => {
        const leaf = pick(look.brights, turn);
        p.blob(leaf, [[-1, 0], [-0.3, -0.45], [0.5, -0.36], [1, 0], [0.5, 0.36], [-0.3, 0.45]], 0.07);
        p.line(lerpColor(leaf, look.ink, 0.5), 0.09, [-1.3, 0], [0.7, 0]);
      }, turn * TAU);
    }
  }
}

function drawLog(pen: Pen, look: Look, skin: Skin, rand: Rand, pass: Pass) {
  const { body } = skin;
  const [bendA, bendB, stub, knot, ringRoll, thick] = rolls(rand, 6);
  const half = 0.072 + thick * 0.022;
  const [a, b] = [(bendA - 0.5) * 0.07, (bendB - 0.5) * 0.07];
  const ribs = sweep([[-0.46, a, half * 0.86], [-0.25, a * 0.2, half * 0.98], [0, b, half], [0.24, b * 0.3, half * 1.03], [0.45, -a * 0.5, half * 1.1]]);
  if (pass === 'rings') {
    drawRings(pen, look, ribs, ringRoll * 3);
    return;
  }
  const dark = lerpColor(body, look.ink, 0.45);
  const lit = lerpColor(body, look.pale, 0.28);
  // Broken branch
  const side = stub < 0.5 ? -1 : 1;
  const [rx, ry] = onBody(ribs, 0.3 + stub * 0.4, side * 0.7);
  pen.limb(body, 0.045, [rx, ry], [rx - 0.03, ry + side * 0.05], [rx - 0.045, ry + side * 0.085]);
  pen.disc(lerpColor(body, look.pale, 0.5), rx - 0.046, ry + side * 0.088, 0.018, 0.013, 0.4);
  pen.form(body, (c) => traceHull(c, ribs));
  // Light along the upper side
  pen.form(lerpColor(body, look.pale, 0.12), (c) => {
    for (let k = 0; k <= 20; k++) c.lineTo(...onBody(ribs, k / 20, -0.94));
    for (let k = 20; k >= 0; k--) c.lineTo(...onBody(ribs, k / 20, -0.28 + 0.1 * Math.sin(k * 1.7)));
    c.closePath();
  }, 0);
  // Cracked bark: long broken zigzags
  for (const [v, shift] of [[-0.62, 0], [-0.2, 0.09], [0.24, 0.03], [0.66, 0.12]]) {
    for (let k = 0; k < 4; k++) {
      const start = shift + k * 0.25;
      const points = [0, 1, 2, 3, 4].map((i) => onBody(ribs, clamp(start + i * 0.036, 0.02, 0.97), v + (i % 2 ? 0.13 : -0.08)));
      const { ctx } = pen;
      ctx.beginPath();
      for (const point of points) ctx.lineTo(...point);
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.0085, 0.9 / pen.pixel);
      ctx.strokeStyle = (k + (v > 0 ? 1 : 0)) % 3 ? dark : lit;
      ctx.stroke();
    }
  }
  // Two knots that could be eyes
  const from = 0.78 + knot * 0.05;
  for (const v of [-0.46, 0.46]) {
    const [x, y] = onBody(ribs, from, v);
    pen.ball(dark, x, y, 0.024, 0.019, 0, 0.003);
    pen.disc(lit, x, y, 0.014, 0.01);
    pen.disc(dark, x, y, 0.006);
  }
  // Sawn end with rings
  const [ex, ey] = onBody(ribs, 1, 0);
  const wood = lerpColor(lerpColor(body, look.gold, 0.4), look.pale, 0.52);
  pen.ball(wood, ex, ey, half * 0.5, half * 1.06);
  for (const r of [0.74, 0.48, 0.22]) {
    pen.ctx.beginPath();
    pen.ctx.ellipse(ex, ey, half * 0.5 * r, half * 1.06 * r, 0, 0, TAU);
    pen.ctx.lineWidth = Math.max(0.006, 0.7 / pen.pixel);
    pen.ctx.strokeStyle = lerpColor(wood, look.ink, 0.42);
    pen.ctx.stroke();
  }
  drawCover(pen, look, ribs, rand, 0.12, 0.72, skin.cover);
}

const CROC: readonly Stop[] = [[-0.5, 1, 0.004], [-0.4, 0.55, 0.024], [-0.27, 0, 0.047], [-0.13, -0.2, 0.08], [0.0, -0.1, 0.098], [0.1, 0, 0.086], [0.165, 0, 0.066]];
/** Head from above, neck at x = 0.15 */
const SKULL: readonly Stop[] = [[0.125, 0, 0.02], [0.142, 0, 0.056], [0.19, 0, 0.078], [0.25, 0, 0.074], [0.31, 0, 0.05], [0.39, 0, 0.041], [0.46, 0, 0.046], [0.5, 0, 0.034], [0.515, 0, 0.006]];

function drawJaw(pen: Pen, look: Look, body: string, upper: boolean) {
  const ribs = sweep(SKULL, 5);
  // Teeth stand out on both sides.
  const teeth = 7;
  for (const side of [-1, 1]) {
    for (let k = 0; k < teeth; k++) {
      const t = 0.42 + (k / teeth) * 0.52;
      const [a, b] = [onBody(ribs, t - 0.024, side * 0.8), onBody(ribs, t + 0.024, side * 0.8)];
      const [x, y] = onBody(ribs, t + 0.004, side);
      pen.poly(look.tooth, [a, [x, y + side * (k % 3 === 1 ? 0.026 : 0.018)], b], 0.0028);
    }
  }
  pen.form(body, (c) => traceHull(c, ribs));
  if (!upper) {
    pen.form(lerpColor(look.red, look.pale, 0.3), (c) => traceHull(c, ribs, 0.68), 0);
    return;
  }
  const dark = lerpColor(body, look.ink, 0.4);
  const lit = lerpColor(body, look.pale, 0.24);
  pen.form(lit, (c) => {
    c.moveTo(0.3, -0.018);
    c.quadraticCurveTo(0.38, -0.03, 0.46, -0.014);
    c.lineTo(0.46, 0.014);
    c.quadraticCurveTo(0.38, 0.03, 0.3, 0.018);
    c.closePath();
  }, 0);
  for (const x of [0.33, 0.37, 0.41]) pen.line(dark, 0.006, [x, -0.022], [x + 0.012, 0], [x, 0.022]);
  pen.ball(body, 0.477, 0, 0.026, 0.034, 0, 0.005);
  for (const side of [-1, 1]) pen.disc(lerpColor(body, look.ink, 0.8), 0.484, side * 0.014, 0.009, 0.006, side * 0.5);
}

function drawEyes(pen: Pen, look: Look, body: string, sleepy: number) {
  const iris = contrastingColor(body, [look.gold, look.pale], 1.5);
  for (const side of [-1, 1]) {
    const [x, y] = [0.236, side * 0.046];
    pen.ball(lerpColor(body, look.pale, 0.12), x, y, 0.036, 0.032, 0, 0.006);
    pen.disc(iris, x + 0.004, y, 0.024, 0.023);
    pen.disc(look.ink, x + 0.006, y, 0.007, 0.02);
    pen.disc(look.pale, x + 0.013, y - 0.009, 0.005);
    if (sleepy > 0.5) {
      pen.form(lerpColor(body, look.pale, 0.12), (c) => {
        c.arc(x, y, 0.031, Math.PI * 0.5, Math.PI * 1.5);
        c.closePath();
      }, 0);
    }
  }
}

interface Beast extends Skin {
  /** 0 floats high, 1 opens its mouth, 2 shows only its eyes and its ridges */
  state: number;
  sleepy: number;
}

function drawCroc(pen: Pen, look: Look, beast: Beast, rand: Rand, pass: Pass) {
  const { ctx } = pen;
  const { body, state } = beast;
  const [swing, ringRoll, jaw, gait] = rolls(rand, 4);
  const bend = (swing - 0.5) * 0.24;
  const ribs = sweep(CROC.map(([x, y, w]): Stop => [x, y * bend, w * 1.06]));
  const skull = sweep(SKULL, 5);
  const sunk = state === 2;
  const below = (color: string) => lerpColor(color, look.water, sunk ? 0.52 : 0);
  if (pass === 'rings') {
    if (!sunk) drawRings(pen, look, [...ribs, ...skull], ringRoll * 3);
    return;
  }
  const dark = lerpColor(body, look.ink, 0.5);
  const lit = lerpColor(body, look.pale, 0.3);
  // Legs paddle just under the surface.
  const wet = lerpColor(body, look.water, 0.42);
  for (const [t, reach, back] of [[0.86, 0.1, 0.02], [0.53, 0.11, -0.05]]) {
    for (const side of [-1, 1]) {
      const [x, y] = onBody(ribs, t, side * 0.8);
      const step = (gait - 0.5) * 0.06 * side;
      const [fx, fy] = [x + back + step, y + side * reach];
      if (sunk) pen.line(below(body), 0.04, [x, y], [x + 0.02 + step, y + side * reach * 0.55], [fx, fy]);
      else pen.limb(wet, 0.04, [x, y], [x + 0.03 + step, y + side * reach * 0.55], [fx, fy]);
      for (const k of [-1, 0, 1]) pen.line(sunk ? below(body) : wet, 0.014, [fx, fy], [fx + 0.024 - Math.abs(k) * 0.006, fy + side * 0.014 + k * 0.018]);
    }
  }
  if (sunk) {
    // Under water there is only a shape.
    pen.form(below(body), (c) => {
      traceHull(c, ribs);
      traceHull(c, skull);
    }, 0);
  } else pen.form(body, (c) => traceHull(c, ribs));

  const bands = 11;
  if (!sunk) {
    // Zigzag bars across the back
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    for (let k = 0; k < bands; k++) {
      const t = 0.14 + (k / bands) * 0.78;
      ctx.beginPath();
      for (let i = 0; i <= 6; i++) ctx.lineTo(...onBody(ribs, t + (i % 2 ? 0.026 : -0.012), -0.96 + i * 0.32));
      ctx.lineWidth = Math.max(0.013, 0.9 / pen.pixel);
      ctx.strokeStyle = k % 2 ? dark : lerpColor(body, look.ink, 0.24);
      ctx.stroke();
    }
  }
  // Rows of ridges: four on the back, two saw edges on the tail
  const teeth = 19;
  for (const v of [-0.62, 0.62, -0.22, 0.22]) {
    for (let k = 0; k < teeth; k++) {
      const t = 0.05 + (k / teeth) * 0.9;
      const tail = t < 0.4;
      if (tail && Math.abs(v) < 0.5) continue;
      const out = tail ? 0.96 : Math.abs(v);
      const side = Math.sign(v);
      const size = tail ? mix(0.016, 0.034, t / 0.4) : 0.03;
      const [x, y] = onBody(ribs, t, side * out);
      const [hx, hy] = onBody(ribs, t + 0.03, side * out);
      const long = Math.hypot(hx - x, hy - y) || 1;
      const [ux, uy] = [(hx - x) / long, (hy - y) / long];
      const to = (along: number, across: number): Dot => [x + ux * along * size - uy * across * size, y + uy * along * size + ux * across * size];
      const lift = tail ? side * 0.62 : 0;
      pen.poly(sunk && Math.abs(v) > 0.5 && !tail ? below(lit) : tail ? body : lit, [to(-0.7, lift * 1.5), to(0.1, -0.42 + lift * 0.4), to(0.7, 0), to(0.1, 0.42 + lift * 0.4)], sunk && Math.abs(v) > 0.5 && !tail ? 0 : 0.0045);
    }
  }
  drawCover(pen, look, ribs, rand, 0.45, 0.9, state === 2 ? 0 : beast.cover);

  if (sunk) {
    // Rings only where something breaks the surface
    for (const [x, y, r] of [[0.236, 0, 0.1], [0.484, 0, 0.052], [-0.02, -bend * 0.15, 0.085]]) {
      for (const [grow, by] of [[1.5, 0.35], [1.15, 0.6]]) {
        ctx.beginPath();
        ctx.ellipse(x, y, r * grow * (x < 0 ? 1.9 : 1), r * grow * 0.86, 0, 0, TAU);
        ctx.lineWidth = Math.max(0.009, 1 / pen.pixel);
        ctx.strokeStyle = lerpColor(look.water, look.foam, by);
        ctx.stroke();
      }
    }
    pen.ball(body, 0.478, 0, 0.028, 0.036, 0, 0.006);
    for (const side of [-1, 1]) pen.disc(lerpColor(body, look.ink, 0.8), 0.486, side * 0.015, 0.009, 0.007);
    pen.ball(body, 0.21, 0, 0.05, 0.075, 0, 0.006);
    drawEyes(pen, look, body, beast.sleepy);
    return;
  }
  const wide = state === 1 ? 0.2 + jaw * 0.12 : 0;
  if (wide) {
    // Mouth open, seen a little from the side
    pen.at(0.17, 0.012, 1, (p) => p.at(-0.17, 0, 1, (q) => drawJaw(q, look, lerpColor(body, look.pale, 0.16), false)), wide);
    pen.at(0.17, -0.012, 1, (p) =>
      p.at(-0.17, 0, 1, (q) => {
        drawJaw(q, look, body, true);
        drawEyes(q, look, body, 0);
      }), -wide * 0.8);
  } else {
    drawJaw(pen, look, body, true);
    drawEyes(pen, look, body, beast.sleepy);
  }
}

// ── Travellers ──────────────────────────────────────────────────────────────

/** Wading bird on y = 0, about one unit tall, looking right */
function drawHeron(pen: Pen, look: Look, body: string, beak: string, roll: number) {
  const wing = lerpColor(body, look.ink, 0.22);
  pen.line(beak, 0.035, [-0.03, -0.42], [-0.02, -0.2], [-0.04, 0]);
  pen.line(beak, 0.035, [0.06, -0.42], roll < 0.5 ? [0.18, -0.26] : [0.05, -0.2], roll < 0.5 ? [0.02, -0.2] : [0.07, 0]);
  pen.blob(body, [[-0.44, -0.34], [-0.2, -0.58], [0.1, -0.62], [0.2, -0.5], [0.08, -0.38], [-0.16, -0.36]], 0.02);
  pen.limb(body, 0.075, [0.12, -0.54], [0.24, -0.68], [0.1, -0.8], [0.18, -0.94]);
  pen.ball(body, 0.21, -0.96, 0.085, 0.07, 0.1, 0.02);
  pen.poly(beak, [[0.27, -0.99], [0.58, -0.93], [0.27, -0.91]], 0.015);
  pen.line(wing, 0.035, [0.17, -1.0], [0.04, -1.03], [-0.08, -0.98]);
  pen.blob(wing, [[-0.5, -0.32], [-0.22, -0.52], [0.04, -0.54], [0.04, -0.42], [-0.16, -0.36]], 0.012);
  pen.disc(look.ink, 0.23, -0.97, 0.018);
}

function drawPerched(pen: Pen, look: Look, body: string, wing: string, beak: string) {
  for (const x of [-0.06, 0.1]) pen.line(beak, 0.06, [x, -0.2], [x, 0]);
  pen.blob(wing, [[-0.34, -0.42], [-0.8, -0.2], [-0.72, -0.06], [-0.28, -0.22]], 0.035);
  pen.blob(body, [[-0.42, -0.36], [-0.1, -0.12], [0.3, -0.24], [0.44, -0.6], [0.34, -0.92], [0.06, -0.92], [-0.06, -0.66], [-0.3, -0.56]], 0.035);
  pen.blob(wing, [[-0.44, -0.4], [-0.16, -0.54], [0.08, -0.42], [-0.04, -0.22], [-0.3, -0.18]], 0.025);
  pen.poly(beak, [[0.42, -0.84], [0.74, -0.72], [0.42, -0.64]], 0.03);
  pen.disc(look.pale, 0.24, -0.76, 0.1);
  pen.disc(look.ink, 0.26, -0.76, 0.06);
}

/** Frog from above, looking up */
function drawFrog(pen: Pen, look: Look, color: string) {
  for (const side of [-1, 1]) {
    pen.limb(color, 0.17, [side * 0.28, 0.3], [side * 0.66, 0.08], [side * 0.48, 0.52], [side * 0.72, 0.6]);
    pen.limb(color, 0.13, [side * 0.26, -0.16], [side * 0.54, -0.2], [side * 0.56, -0.46]);
  }
  pen.blob(color, [[0, -0.62], [0.3, -0.5], [0.4, -0.1], [0.32, 0.36], [0, 0.54], [-0.32, 0.36], [-0.4, -0.1], [-0.3, -0.5]]);
  const lit = lerpColor(color, look.pale, 0.5);
  for (const side of [-1, 1]) {
    pen.line(lit, 0.08, [side * 0.18, -0.26], [side * 0.2, 0.06], [side * 0.14, 0.34]);
    pen.ball(lit, side * 0.25, -0.46, 0.15, 0.15);
    pen.disc(look.ink, side * 0.26, -0.49, 0.08, 0.08);
  }
}

function drawPad(pen: Pen, look: Look, color: string, flower: string | undefined, turn: number) {
  pen.at(0, 0, 1, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 1, 0.24, TAU - 0.24);
      c.closePath();
    }, 0.05);
    const vein = lerpColor(color, look.ink, 0.32);
    for (let k = 1; k < 8; k++) p.line(vein, 0.035, [0, 0], [Math.cos((k / 8) * TAU) * 0.84, Math.sin((k / 8) * TAU) * 0.84]);
  }, turn);
  if (!flower) return;
  for (const [count, far, long] of [[8, 0.42, 0.34], [6, 0.24, 0.24]]) {
    for (let k = 0; k < count; k++) {
      const angle = (k / count) * TAU + far;
      pen.ball(far > 0.3 ? flower : lerpColor(flower, look.pale, 0.45), Math.cos(angle) * far, Math.sin(angle) * far, long, long * 0.4, angle, 0.035);
    }
  }
  pen.ball(look.gold, 0, 0, 0.13, 0.13, 0, 0.03);
}

/** A canoe from above, one unit long, and somebody who holds quite still in it */
function drawCanoe(pen: Pen, look: Look, rand: Rand, pass: Pass) {
  const [tone, second, skinRoll, hatRoll, ringRoll] = rolls(rand, 5);
  const { ctx } = pen;
  const hull = pick(look.brights, tone);
  const inside = lerpColor(hull, look.ink, 0.5);
  const ribs = sweep([[-0.5, 0, 0.004], [-0.38, 0, 0.055], [-0.2, 0, 0.092], [0, 0, 0.1], [0.2, 0, 0.092], [0.38, 0, 0.055], [0.5, 0, 0.004]]);
  if (pass === 'rings') {
    drawRings(pen, look, ribs, ringRoll * 3);
    return;
  }
  pen.form(hull, (c) => traceHull(c, ribs));
  const stripe = contrastingColor(hull, [look.pale, look.gold, look.ink], 1.5);
  // Painted teeth, so that nobody bites first
  ctx.beginPath();
  for (let k = 0; k <= 34; k++) ctx.lineTo(...onBody(ribs, 0.06 + (k / 34) * 0.88, k % 2 ? 0.97 : 0.74));
  for (let k = 34; k >= 0; k--) ctx.lineTo(...onBody(ribs, 0.06 + (k / 34) * 0.88, k % 2 ? -0.97 : -0.74));
  ctx.closePath();
  ctx.fillStyle = stripe;
  ctx.fill();
  pen.form(inside, (c) => {
    for (let k = 0; k <= 24; k++) c.lineTo(...onBody(ribs, 0.1 + (k / 24) * 0.8, 0.7));
    for (let k = 24; k >= 0; k--) c.lineTo(...onBody(ribs, 0.1 + (k / 24) * 0.8, -0.7));
    c.closePath();
  }, 0.004);
  const bench = lerpColor(hull, look.pale, 0.45);
  for (const x of [-0.24, 0.02, 0.22]) pen.form(bench, (c) => c.roundRect(x - 0.016, -0.066, 0.032, 0.132, 0.006), 0.004);
  const skin = pick(look.skins, skinRoll);
  const shirt = contrastingColor(skin, [pick(withoutColor(look.brights, hull), second), look.pale, look.ink], 1.5);
  const hat = contrastingColor(shirt, [lerpColor(look.gold, look.pale, 0.35), look.pale, look.ink], 1.3);
  // Paddle lifted out of the water
  pen.limb(lerpColor(look.gold, look.pale, 0.2), 0.013, [-0.02, -0.19], [0.05, 0], [0.12, 0.19]);
  for (const [x, y] of [[-0.028, -0.21], [0.128, 0.21]]) pen.ball(lerpColor(look.gold, look.pale, 0.2), x, y, 0.02, 0.045, -0.35, 0.005);
  for (const side of [-1, 1]) pen.limb(shirt, 0.03, [-0.03, side * 0.05], [0.02, side * 0.078], [0.05 + side * 0.02, side * 0.05]);
  for (const side of [-1, 1]) pen.ball(skin, 0.05 + side * 0.022, side * 0.052, 0.014, 0.014, 0, 0.004);
  pen.ball(shirt, -0.035, 0, 0.042, 0.066, 0, 0.005);
  pen.ball(skin, 0, 0, 0.034, 0.034, 0, 0.004);
  pen.ball(hat, -0.012, 0, 0.058, 0.058, 0, 0.005);
  for (const r of [0.042, 0.028]) {
    ctx.beginPath();
    ctx.arc(-0.012, 0, r, 0, TAU);
    ctx.lineWidth = Math.max(0.004, 0.6 / pen.pixel);
    ctx.strokeStyle = lerpColor(hat, look.ink, 0.35);
    ctx.stroke();
  }
  pen.disc(pick(look.brights, hatRoll), -0.012, 0, 0.016);
  // A dog in the bow, and the luggage
  const dog = lerpColor(look.gold, look.ink, 0.35);
  pen.ball(dog, 0.24, 0, 0.036, 0.026, 0, 0.004);
  pen.ball(dog, 0.285, 0, 0.026, 0.024, 0, 0.004);
  for (const side of [-1, 1]) pen.ball(lerpColor(dog, look.ink, 0.35), 0.276, side * 0.024, 0.016, 0.009, side * 0.5, 0.003);
  pen.disc(look.ink, 0.309, 0, 0.006);
  pen.form(pick(look.brights, second), (c) => c.roundRect(-0.2, -0.042, 0.065, 0.05, 0.008), 0.004);
  pen.ball(pick(look.brights, hatRoll), -0.15, 0.03, 0.024, 0.024, 0, 0.004);
}

// scheme-mode: semantic — a muddy river from the background and the warm colours, travellers and flowers from the strong ones
export const crocodileRiverLogs: PatternGenerator = {
  name: 'crocodile-river-logs',
  displayName: 'Crocodile River Logs',
  description:
    'A brown river full of floating logs, and half of them are crocodiles: zigzag backs, teeth and eyes just above the water, with herons, frogs, water lilies and a very careful canoe. Hidden animals, chevron, alligator.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crocSize = getParam(options, paramDefs, 'crocSize');
    const disguise = getParam(options, paramDefs, 'disguise');
    const travellers = getParam(options, paramDefs, 'travellers');
    // Animals shrink more slowly than the slider grows, so eyes and teeth stay visible. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.9, 0.55, 0.72] : [0.12, 0.5, 0.3]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const paint = paintBox(brights, bg);
    const [red, gold, green] = [paint(5, 0.4), paint(44, 0), paint(130, 0.2)];
    const mud = lerpColor(lerpColor(red, gold, 0.6), ink, 0.3);
    const water = single ? lerpColor(bg, mud, 0.24) : lerpColor(bg, lerpColor(mud, green, 0.12), night ? 0.26 : 0.52);
    const warm = hasWarmth(fgColors) && !single;
    const look: Look = {
      ink,
      pale,
      water,
      foam: lerpColor(water, pale, night ? 0.5 : 0.75),
      green,
      gold,
      red,
      tooth: lerpColor(pale, gold, 0.1),
      brights,
      skins: warm ? ['#8a573a', '#c98c61', '#6b4027', '#e5ae86'] : [0.85, 0.55, 0.7].map((by) => lerpColor(ink, pale, by)),
    };
    const [slideX, slideY, canoeSide, stateShift] = rolls(place(0), 4);

    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const visible = pictureTest({ width, height }, { unit });
    const cols = Math.ceil(halfX / COLUMN) + 1;

    // The current: soft chevron bands with streaks of light
    const fall = Math.tan(LEAN) * COLUMN;
    const crease = (x: number) => {
      const t = mod(x / COLUMN - slideX + 0.5, 2);
      const up = t < 1 ? t : 2 - t;
      return (up * up * (3 - 2 * up) * 0.35 + up * 0.65) * fall;
    };
    const step = 0.035;
    const bandRows = Math.ceil((halfY + fall) / ROW) + 1;
    for (let k = -bandRows; k <= bandRows; k++) {
      const [tone, w1, w2] = rolls(place(1, k), 3);
      const y0 = (k + slideY) * ROW - fall / 2;
      ctx.beginPath();
      for (let x = -halfX - step; x <= halfX + step; x += step) ctx.lineTo(x, y0 + crease(x) + 0.012 * Math.sin(x * 9 + w1 * TAU));
      for (let x = halfX + step; x >= -halfX - step; x -= step) ctx.lineTo(x, y0 + crease(x) + ROW * (0.42 + w2 * 0.2) + 0.012 * Math.sin(x * 8 + w2 * TAU));
      ctx.fillStyle = k % 2 ? lerpColor(water, ink, 0.05 + tone * 0.05) : lerpColor(water, pale, 0.05 + tone * 0.07);
      ctx.fill();
      const cell = 0.24;
      ctx.strokeStyle = lerpColor(water, look.foam, 0.42);
      ctx.lineWidth = Math.max(0.0045, 1 / unit);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX; i++) {
        const [u, v, long] = rolls(place(2, k, i), 3);
        const x = (i + u) * cell;
        const y = y0 + v * ROW;
        for (let s = 0; s <= 5; s++) {
          const px = x + (s / 5) * (0.05 + long * 0.13);
          ctx[s ? 'lineTo' : 'moveTo'](px, y + crease(px) + 0.004 * Math.sin(s * 2));
        }
      }
      ctx.stroke();
    }

    const length = 0.64 * crocSize;
    const rows = Math.ceil((halfY + 0.35) / ROW) + 1;
    const bark = [mud, lerpColor(mud, ink, 0.2), lerpColor(mud, green, 0.28), lerpColor(mud, pale, 0.16)];
    const small = unit < 190;
    interface Item {
      y: number;
      draw: (pass: Pass) => void;
      rider?: () => void;
    }
    const items: Item[] = [];
    // One canoe in every block of five columns and seven rows, the first one close to the middle
    const isCanoe = (col: number, row: number) => mod(col - (canoeSide < 0.5 ? 0 : 1), 5) === 0 && mod(row + Math.floor(col / 5) * 3, 7) === 0;
    for (let col = -cols; col <= cols; col++) {
      const tilt = mod(col, 2) ? -LEAN : LEAN;
      const [offset] = rolls(place(3, col), 1);
      for (let row = -rows; row <= rows; row++) {
        const [u, v, kind, flip, barkRoll, stateRoll, sizeRoll, come, who, tone, second, far, tiltRoll, sleepy] = rolls(place(4, col, row), 14);
        const x = (col + slideX + (u - 0.5) * 0.12) * COLUMN;
        const y = (row + slideY + offset * 0.5 + (v - 0.5) * 0.16) * ROW;
        if (!visible(x, y, 0.48)) continue;
        const own = () => place(5, col, row);
        const turn = tilt + (tiltRoll - 0.5) * 0.1;
        const mirror = flip < 0.5;
        if (isCanoe(col, row)) {
          items.push({ y, draw: (pass) => pen.at(x, y, length * 1.16, (p) => drawCanoe(p, look, own(), pass), turn, mirror, 0.0065) });
          continue;
        }
        // The rows above and below a canoe stay clear in the middle: only lilies there
        if (isCanoe(col, row - 1) || isCanoe(col, row + 1) || kind > 0.93) {
          const pads = own();
          for (const [dx, dy, r, more] of [[-0.12, 0.01, 0.052, 1], [0.02, -0.03, 0.036, 0], [0.13, 0.03, 0.044, 0]]) {
            const [t1, t2] = rolls(pads, 2);
            const flower = more && tone < 0.7 ? contrastingColor(green, [pick(withoutColor(brights, green), second), pale], 1.5) : undefined;
            items.push({ y: y - 0.2, draw: (pass) => pass === 'body' && pen.at(x + dx, y + dy, r, (p) => drawPad(p, look, lerpColor(green, t1 < 0.5 ? gold : pale, 0.18), flower, t2 * TAU)) });
          }
          continue;
        }
        const croc = mod(col + row * 2 + (kind < 0.24 ? 1 : 0), 2) === 0 ? kind < 0.72 : kind > 0.5;
        const size = length * (0.9 + sizeRoll * 0.2);
        const tint = pick(bark, barkRoll);
        const bold = clamp(1 - disguise * 1.15);
        const state = mod(Math.floor(stateShift * 3) + col + row, 3) === 0 && stateRoll < 0.75 ? 2 : stateRoll < mix(0.75, 0.22, disguise) ? 1 : 0;
        const body = croc ? lerpColor(tint, single ? pick(brights, tone) : lerpColor(green, gold, tone * 0.45), bold * 0.62) : tint;
        items.push({
          y,
          draw: (pass) =>
            pen.at(x, y, size, (p) => {
              if (croc) drawCroc(p, look, { body, state, cover: disguise * 0.9 - 0.12, sleepy: sleepy * 0.4 + disguise * 0.45 }, own(), pass);
              else drawLog(p, look, { body, cover: 0.55 }, own(), pass);
            }, turn, mirror, 0.0072),
          rider:
            come < travellers * 0.95 && !(croc && state === 2)
              ? () => {
                  const along = (far - 0.6) * 0.32 * size * (mirror ? -1 : 1);
                  const [px, py] = [x + Math.cos(turn) * along, y + Math.sin(turn) * along];
                  const color = contrastingColor(body, [pick(brights, tone), pale, ink], 1.6);
                  const beak = contrastingColor(water, [gold, red, ink, pale], 1.35);
                  if (who < 0.36) pen.at(px, py + 0.01, 0.24, (p) => drawHeron(p, look, contrastingColor(water, [tone < 0.5 ? pale : color, pale, ink], 1.3), beak, second), 0, second < 0.5, 0.02);
                  else if (who < 0.68) {
                    const count = small ? 1 : 1 + Math.floor(second * 3);
                    for (let k = 0; k < count; k++) {
                      const bird = contrastingColor(body, [brights[(Math.floor(tone * brights.length) + k) % brights.length], pale, ink], 1.4);
                      const dx = (k - (count - 1) / 2) * 0.082;
                      pen.at(px + dx * Math.cos(turn), py + dx * Math.sin(turn) + 0.008, 0.088, (p) => drawPerched(p, look, bird, lerpColor(bird, ink, 0.3), contrastingColor(bird, [gold, pale, ink], 1.4)), 0, second < 0.5, 0.035);
                    }
                  } else {
                    const frog = contrastingColor(body, [who < 0.86 ? green : color, lerpColor(green, pale, 0.45), pale, ink], 1.4);
                    pen.at(px, py, 0.062, (p) => drawFrog(p, look, frog), (second - 0.5) * 2, false, 0.05);
                  }
                }
              : undefined,
        });
      }
    }
    items.sort((a, b) => a.y - b.y);
    for (const { draw } of items) draw('rings');
    for (const { draw } of items) draw('body');
    for (const { rider } of items) rider?.();

    // Fallen leaves and bubbles drift in the gaps.
    if (!small) {
      const cell = 0.17;
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX; i++) {
        for (let k = Math.floor(-halfY / cell) - 1; k * cell < halfY; k++) {
          const [u, v, keep] = rolls(place(6, i, k), 3);
          const [x, y] = [(i + u) * cell, (k + v) * cell];
          if (keep > 0.4 || items.some((item) => Math.abs(item.y - y) < 0.075)) continue;
          ctx.strokeStyle = withAlpha(look.foam, 0.7);
          ctx.lineWidth = Math.max(0.003, 0.8 / unit);
          for (const [dx, dy, r] of [[0, 0, 0.011], [0.02, -0.012, 0.007], [0.012, 0.016, 0.005]]) {
            ctx.beginPath();
            ctx.arc(x + dx, y + dy, r, 0, TAU);
            ctx.stroke();
          }
        }
      }
    }
    ctx.restore();
  },
};
