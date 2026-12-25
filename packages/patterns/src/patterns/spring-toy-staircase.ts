import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'springSize', label: 'Spring Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stretch', label: 'Stretch (tight to wide open)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'stairs', label: 'Stairs (low to steep)', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** One step, in shares of the canvas's short side: how far it runs and how far it drops. */
const RUN = 0.35;
const RISE = 0.17;
/** From one flight of stairs down to the next */
const FLIGHT = 0.76;
/** From the front edge of a step to its back edge, as seen */
const BACK: Dot = [0.075, -0.1];
/** Ring radius of a spring of size 1 */
const RING = 0.082;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  gold: string;
  fur: string;
  brights: string[];
  rainbow: string[];
  skins: string[];
  hairs: string[];
  /** Pixels per unit */
  unit: number;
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
}

// ── Springs ─────────────────────────────────────────────────────────────────

interface Coil {
  /** Middle line from the lower end to the upper end or over to the other end */
  spine: readonly Dot[];
  radius: number;
  /** Rings lie this close at both ends; the rest opens up. */
  packed: number;
  rings: number;
  /** One colour, or several that run through the coil */
  colors: readonly string[];
  metal: boolean;
}

function bezier(a: Dot, b: Dot, c: Dot, d: Dot, steps = 40): Dot[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [p * a[0] + q * b[0] + r * c[0] + s * d[0], p * a[1] + q * b[1] + r * c[1] + s * d[1]] as const;
  });
}

/** Straight up from `a`, over in a round arch, and straight down to `b`. */
function archOver(a: Dot, b: Dot, high: number): Dot[] {
  const half = (b[0] - a[0]) / 2;
  const crown = a[1] - high + half;
  const points: Dot[] = [];
  for (let i = 0; i < 8; i++) points.push([a[0], mix(a[1], crown, i / 8)]);
  for (let i = 0; i <= 28; i++) points.push([a[0] + half - Math.cos((i / 28) * Math.PI) * half, crown - Math.sin((i / 28) * Math.PI) * half * 0.94]);
  for (let i = 1; i <= 8; i++) points.push([b[0], mix(crown, b[1], i / 8)]);
  return points;
}

/** A smooth open line through a few points. */
function through(points: readonly Dot[], per = 12): Dot[] {
  const result: Dot[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    result.push(...bezier(b, [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6], [c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6], c, per).slice(i === 0 ? 0 : 1));
  }
  return result;
}

const HALF_TURN = 12;

/**
 * A real coil round its middle line. The far half of each ring is drawn first
 * and stays visible between the near halves.
 */
function drawCoil(ctx: Ctx, look: Look, coil: Coil) {
  const { spine, radius, rings, packed, colors, metal } = coil;
  const along = [0];
  for (let i = 1; i < spine.length; i++) along.push(along[i - 1] + Math.hypot(spine[i][0] - spine[i - 1][0], spine[i][1] - spine[i - 1][1]));
  const total = along[along.length - 1];
  const wire = Math.max(radius * 0.105, 1.5 / look.unit);
  const close = wire * 1.42;
  const ends = Math.min(rings * 0.3, (total * 0.4) / close) * packed;
  const open = Math.max(1, rings - ends * 2);
  // Distance along the middle line after so many turns: tight, opening, wide, closing, tight
  const wide = Math.max(0, total - ends * 2 * close);
  const distance = (turn: number) => {
    if (turn < ends) return turn * close;
    if (turn > ends + open) return total - (rings - turn) * close;
    const t = (turn - ends) / open;
    return ends * close + (t - (Math.sin(t * TAU) / TAU) * 0.75) * wide;
  };
  let k = 1;
  const points: Dot[] = [];
  const count = Math.round(rings) * HALF_TURN * 2;
  for (let i = 0; i <= count; i++) {
    const turn = i / (HALF_TURN * 2);
    const s = Math.max(0, Math.min(total, distance(turn)));
    while (k < spine.length - 1 && along[k] < s) k++;
    const t = (s - along[k - 1]) / (along[k] - along[k - 1] || 1);
    const [x, y] = [mix(spine[k - 1][0], spine[k][0], t), mix(spine[k - 1][1], spine[k][1], t)];
    const [a, b] = [spine[Math.max(0, k - 2)], spine[Math.min(spine.length - 1, k + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [tx, ty] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    // Rings lie flat and show from above where the coil stands, and turn on edge where it lies.
    const squash = 0.3 * -ty + 0.13 * tx * tx * Math.sign(tx || 1);
    const angle = turn * TAU;
    const [u, v] = [Math.cos(angle) * radius, Math.sin(angle) * radius * squash];
    points.push([x - ty * u - tx * v, y + tx * u - ty * v]);
  }
  const halves = Math.round(rings) * 2;
  const trace = (half: number, from = 0, to = HALF_TURN) => {
    const start = half * HALF_TURN;
    ctx.moveTo(...points[start + from]);
    for (let i = from + 1; i <= to; i++) ctx.lineTo(...points[start + i]);
  };
  const tint = (half: number) => colors[Math.min(colors.length - 1, Math.floor((half / halves) * colors.length))];
  const pass = (near: boolean, color: string | ((base: string) => string), width: number, from = 0, to = HALF_TURN) => {
    ctx.lineWidth = width;
    const groups = typeof color === 'string' ? [undefined] : [...new Set(colors)];
    for (const group of groups) {
      ctx.strokeStyle = typeof color === 'string' ? color : color(group ?? colors[0]);
      ctx.beginPath();
      for (let half = near ? 0 : 1; half < halves; half += 2) if (group === undefined || tint(half) === group) trace(half, from, to);
      ctx.stroke();
    }
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const rim = Math.max(wire * 0.5, 1 / look.unit);
  const dark = deep(look, metal ? look.metal : colors[0], 0.8);
  pass(false, dark, wire + rim);
  pass(false, (base) => deep(look, base, 0.42), wire);
  pass(true, dark, wire + rim);
  pass(true, (base) => base, wire);
  if (wire * look.unit < 2.2) return;
  pass(true, (base) => deep(look, base, metal ? 0.4 : 0.25), wire * 0.92, 0, 3);
  pass(true, (base) => light(look, base, metal ? 0.9 : 0.7), wire * (metal ? 0.72 : 0.5), 6, 9);
}

// ── Things on the steps. They stand at (0, 0) and are about one unit tall. ──

function cube(pen: Pen, x: number, y: number, size: number, color: string, mark: string, kind: number, turn = 0) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  pen.poly(light(look, color, 0.35), [[-0.5, -1], [-0.26, -1.26], [0.74, -1.26], [0.5, -1]], 0.09);
  pen.poly(deep(look, color, 0.32), [[0.5, -1], [0.74, -1.26], [0.74, -0.26], [0.5, 0]], 0.09);
  pen.box(color, -0.5, -1, 1, 1, 0.05, 0.09);
  pen.flat(light(look, color, 0.72), -0.39, -0.89, 0.78, 0.78, 0.06);
  ctx.translate(0, -0.5);
  if (kind % 4 === 0) pen.disc(mark, 0, 0, 0.26);
  else if (kind % 4 === 1) pen.facet(mark, [-0.3, 0.24], [0, -0.3], [0.3, 0.24]);
  else if (kind % 4 === 2) pen.facet(mark, ...Array.from({ length: 10 }, (_, i) => [Math.sin((i / 10) * TAU) * (i % 2 ? 0.15 : 0.34), -Math.cos((i / 10) * TAU) * (i % 2 ? 0.15 : 0.34)] as const));
  else {
    pen.disc(mark, -0.13, -0.08, 0.16);
    pen.disc(mark, 0.13, -0.08, 0.16);
    pen.facet(mark, [-0.27, -0.01], [0.27, -0.01], [0, 0.3]);
  }
  ctx.restore();
}

function blockPile(pen: Pen, colors: readonly string[], roll: number) {
  const { look } = pen;
  const kind = Math.floor(roll * 4);
  const [a, b, c] = colors;
  cube(pen, -0.3, 0, 0.46, a, deep(look, a, 0.3), kind);
  cube(pen, 0.26, 0.03, 0.46, b, deep(look, b, 0.3), kind + 1);
  cube(pen, -0.06, -0.47, 0.44, c, deep(look, c, 0.3), kind + 2, (roll - 0.5) * 0.35);
}

function beachBall(pen: Pen, colors: readonly string[], roll: number) {
  const { ctx, look } = pen;
  const r = 0.36;
  pen.ball(look.pale, 0, -r, r, r, 0, 0.06);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, -r, r, 0, TAU);
  ctx.clip();
  const turn = roll * TAU;
  for (let i = 0; i < 3; i++) {
    const a = turn + (i / 3) * TAU;
    ctx.fillStyle = colors[i];
    ctx.beginPath();
    ctx.moveTo(-0.08, -r - 0.1);
    ctx.arc(-0.08, -r - 0.1, r * 1.6, a, a + TAU / 6);
    ctx.fill();
  }
  pen.disc(withAlpha(look.ink, 0.16), 0.2, -0.16, 0.3, 0.26);
  ctx.restore();
  pen.disc(colors[0], -0.08, -r - 0.1, 0.055);
  pen.disc(look.pale, -0.16, -r - 0.2, 0.05, 0.035, -0.6);
}

function toyCar(pen: Pen, colors: readonly string[]) {
  const { look } = pen;
  const [body, trim] = colors;
  pen.form(body, (ctx) => {
    ctx.moveTo(-0.5, -0.12);
    ctx.lineTo(-0.5, -0.32);
    ctx.quadraticCurveTo(-0.48, -0.42, -0.34, -0.42);
    ctx.lineTo(-0.24, -0.66);
    ctx.quadraticCurveTo(-0.2, -0.72, -0.1, -0.72);
    ctx.lineTo(0.12, -0.72);
    ctx.quadraticCurveTo(0.2, -0.72, 0.26, -0.44);
    ctx.quadraticCurveTo(0.52, -0.42, 0.52, -0.26);
    ctx.lineTo(0.52, -0.12);
    ctx.closePath();
  });
  pen.poly(look.pale, [[-0.2, -0.44], [-0.13, -0.63], [0.0, -0.63], [0.0, -0.44]], 0.035);
  pen.poly(look.pale, [[0.06, -0.44], [0.06, -0.63], [0.12, -0.63], [0.17, -0.44]], 0.035);
  pen.flat(trim, -0.46, -0.31, 0.95, 0.07, 0.02);
  for (const x of [-0.28, 0.3]) {
    pen.ball(look.ink, x, -0.12, 0.14, 0.14, 0, 0.03);
    pen.disc(look.gold, x, -0.12, 0.065);
  }
}

/** A cat that has just met a walking spring: up on its toes with a puffed tail. */
function startledCat(pen: Pen, collar: string) {
  const { ctx, look } = pen;
  const { fur } = look;
  const dark = deep(look, fur, 0.4);
  const line = deep(look, fur, 0.76);
  const belly = light(look, fur, 0.55);
  // Puffed tail
  pen.form(fur, (c) => {
    const n = 9;
    const middle = bezier([-0.3, -0.52], [-0.62, -0.62], [-0.66, -0.95], [-0.42, -1.22], n);
    const wide = [0.05, 0.11, 0.15, 0.17, 0.17, 0.16, 0.14, 0.11, 0.07, 0.0];
    const side = (i: number, sign: number, out: number): Dot => {
      const [a, b] = [middle[Math.max(0, i - 1)], middle[Math.min(n, i + 1)]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [middle[i][0] - ((b[1] - a[1]) / long) * wide[i] * sign * out, middle[i][1] + ((b[0] - a[0]) / long) * wide[i] * sign * out];
    };
    for (let i = 0; i <= n; i++) {
      c.lineTo(...side(i, 1, 0.75));
      if (i < n) c.lineTo(...side(i, 1, 1.15));
    }
    for (let i = n; i >= 0; i--) {
      c.lineTo(...side(i, -1, 1.15));
      c.lineTo(...side(i, -1, 0.75));
    }
    c.closePath();
  }, 0.045);
  for (const [x, foot] of [[-0.2, -0.27], [0.16, 0.13]]) {
    pen.line(line, 0.155, [x, -0.42], [foot, -0.05]);
    pen.line(dark, 0.11, [x, -0.42], [foot, -0.05]);
  }
  const body = (c: Ctx) => {
    c.moveTo(-0.38, -0.36);
    c.bezierCurveTo(-0.44, -0.72, -0.2, -0.98, 0.02, -0.94);
    c.bezierCurveTo(0.24, -0.9, 0.34, -0.68, 0.36, -0.38);
    c.bezierCurveTo(0.2, -0.5, -0.2, -0.56, -0.38, -0.36);
  };
  pen.form(fur, body, 0.045);
  ctx.save();
  ctx.beginPath();
  body(ctx);
  ctx.clip();
  for (const x of [-0.26, -0.12, 0.02]) pen.line(dark, 0.055, [x, -1.0], [x + 0.03, -0.72]);
  ctx.restore();
  for (const [x, foot] of [[-0.31, -0.38], [0.29, 0.32]]) {
    pen.line(line, 0.165, [x, -0.42], [foot, -0.06]);
    pen.line(fur, 0.12, [x, -0.42], [foot, -0.06]);
    pen.line(belly, 0.115, [foot, -0.06], [foot + 0.02, -0.055]);
  }
  // Fur stands up along the back
  ctx.fillStyle = fur;
  // Head
  ctx.save();
  ctx.translate(0.4, -0.82);
  for (const side of [-1, 1]) {
    pen.poly(fur, [[side * 0.2, -0.06], [side * 0.25, -0.33], [side * 0.05, -0.17]], 0.045);
    pen.facet(lerpColor(belly, nearestHue(look.brights, 355), 0.35), [side * 0.18, -0.12], [side * 0.21, -0.26], [side * 0.1, -0.18]);
  }
  pen.ball(fur, 0, 0, 0.24, 0.215, 0, 0.045);
  for (const x of [-0.06, 0, 0.06]) pen.line(dark, 0.03, [x, -0.19], [x * 0.9, -0.12]);
  for (const side of [-1, 1]) {
    pen.ball(look.pale, side * 0.1, -0.02, 0.078, 0.085, 0, 0.025);
    pen.disc(look.ink, side * 0.1, -0.015, 0.03);
    pen.line(look.pale, 0.015, [side * 0.13, 0.08], [side * 0.36, 0.05]);
    pen.line(look.pale, 0.015, [side * 0.13, 0.11], [side * 0.35, 0.14]);
  }
  pen.disc(belly, 0, 0.105, 0.09, 0.065);
  pen.ball(look.ink, 0, 0.125, 0.035, 0.045, 0, 0.01);
  pen.facet(deep(look, nearestHue(look.brights, 355), 0.15), [-0.03, 0.055], [0.03, 0.055], [0, 0.085]);
  ctx.restore();
  pen.curve(collar, 0.06, [0.22, -0.68], [0.28, -0.6], [0.42, -0.57], [0.52, -0.62]);
}

/** A child who lets a spring go. The hand on the spring is at `HAND`. */
const HAND: Dot = [0.5, -0.63];
function child(pen: Pen, colors: readonly string[], skin: string, hair: string, roll: number) {
  const { ctx, look } = pen;
  const [shirt, trousers, shoes] = colors;
  const limb = (color: string, width: number, ...points: Dot[]) => {
    pen.line(deep(look, color, 0.74), width + 0.045, ...points);
    pen.line(color, width, ...points);
  };
  // Far arm and legs
  limb(deep(look, shirt, 0.25), 0.085, [0.06, -0.6], [0.2, -0.5], [0.33, -0.66]);
  limb(skin, 0.06, [0.33, -0.66], [HAND[0] - 0.09, HAND[1] - 0.06]);
  for (const [a, b, c, color] of [
    [[-0.02, -0.4], [0.08, -0.22], [0.02, -0.06], deep(look, trousers, 0.22)],
    [[-0.08, -0.4], [-0.12, -0.2], [-0.2, -0.06], trousers],
  ] as const) {
    limb(color, 0.115, a, b, c);
    pen.form(shoes, (p) => p.roundRect(c[0] - 0.06, c[1] - 0.02, 0.19, 0.085, [0.05, 0.06, 0.02, 0.02]), 0.03);
  }
  // Body bends forward
  pen.blob(shirt, [[-0.16, -0.4], [-0.13, -0.56], [0.0, -0.7], [0.14, -0.67], [0.12, -0.52], [0.05, -0.36], [-0.06, -0.33]], 0.04);
  ctx.save();
  ctx.beginPath();
  traceBlob(ctx, [[-0.16, -0.4], [-0.13, -0.56], [0.0, -0.7], [0.14, -0.67], [0.12, -0.52], [0.05, -0.36], [-0.06, -0.33]]);
  ctx.clip();
  for (const k of [0, 1, 2]) pen.line(light(look, shirt, 0.65), 0.028, [-0.2 + k * 0.03, -0.42 - k * 0.09], [0.12 + k * 0.03, -0.35 - k * 0.09]);
  ctx.restore();
  // Head
  ctx.save();
  ctx.translate(0.13, -0.84);
  ctx.rotate(0.16);
  if (roll > 0.5) {
    pen.ball(hair, -0.2, 0.02, 0.085, 0.1, 0.5, 0.03);
    pen.disc(shirt, -0.145, -0.02, 0.03);
  }
  pen.ball(skin, 0, 0, 0.155, 0.16, 0, 0.035);
  pen.form(hair, (c) => {
    c.moveTo(0.13, -0.07);
    c.bezierCurveTo(0.1, -0.21, -0.12, -0.22, -0.165, -0.05);
    c.bezierCurveTo(-0.18, 0.03, -0.15, 0.09, -0.11, 0.1);
    c.bezierCurveTo(-0.1, 0.0, -0.05, -0.06, 0.13, -0.07);
  }, 0.03);
  pen.disc(look.ink, 0.075, 0.005, 0.02, 0.026);
  pen.disc(lerpColor(skin, nearestHue(look.brights, 5), 0.4), 0.035, 0.062, 0.032, 0.022);
  pen.curve(deep(look, skin, 0.7), 0.018, [0.065, 0.08], [0.085, 0.105], [0.115, 0.1], [0.135, 0.075]);
  pen.disc(skin, 0.158, 0.025, 0.026);
  pen.disc(lerpColor(skin, look.ink, 0.14), -0.075, 0.03, 0.028, 0.035);
  ctx.restore();
  // Near arm and hand
  limb(shirt, 0.09, [0.02, -0.6], [0.14, -0.44], [0.3, -0.52]);
  limb(skin, 0.062, [0.3, -0.52], [HAND[0] - 0.04, HAND[1] + 0.02]);
  pen.ball(skin, HAND[0] - 0.02, HAND[1] + 0.01, 0.05, 0.045, 0, 0.03);
}

// scheme-mode: semantic — each flight is a tint of the background, springs in metal, single colours and the palette's rainbow
export const springToyStaircase: PatternGenerator = {
  name: 'spring-toy-staircase',
  displayName: 'Spring Toy Staircase',
  description:
    'Coiled spring toys walk down flights of stairs: shining metal and rainbow coils arch from step to step, stand in stacks, lean over and tangle, past toy blocks, a child letting one go and a very startled cat. Retro toy, helix, kinetic.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const springSize = getParam(options, paramDefs, 'springSize');
    const stretch = getParam(options, paramDefs, 'stretch');
    const stairs = getParam(options, paramDefs, 'stairs');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single ? [0.22, 0.58, 0.4].map((by) => lerpColor(ink, pale, night ? by + 0.25 : by)) : strong;
    const warm = hasWarmth(fgColors) && !single;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, mirrorRoll, firstGroup, firstColour, firstFlight] = rolls(place(0), 6);
    // Neighbours in the rainbow are neighbours on the colour wheel.
    const wheel = [355, 35, 60, 140, 215, 280].map((hue) => nearestHue(brights, hue));
    const rainbow = wheel.filter((color, i) => wheel.indexOf(color) === i);
    const look: Look = {
      bg,
      ink,
      pale,
      metal: lerpColor(ink, pale, 0.68),
      gold: single ? brights[1] : nearestHue(brights, 45),
      fur: single ? brights[0] : lerpColor(ink, warm ? nearestHue(brights, 24) : pale, night ? 0.6 : 0.34),
      brights,
      rainbow: rainbow.length > 2 ? rainbow : [brights[0], light({ pale } as Look, brights[0], 0.35), brights[brights.length - 1]],
      skins: warm ? ['#f2c9a8', '#c98d62', '#8d5a3c', '#e4ad84'] : [0.86, 0.66, 0.74].map((by) => lerpColor(ink, pale, by)),
      hairs: warm ? ['#3a2a24', '#6b4027', '#22201f', '#b06a34'] : [0.12, 0.3, 0.02].map((by) => lerpColor(ink, pale, by)),
      unit,
    };
    const way = mirrorRoll < 0.5 ? 1 : -1;
    const rise = RISE * stairs;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * way, unit);
    const visible = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const slope = rise / RUN;
    /** Front left corner of a step, at the height of its tread */
    const corner = (flight: number, step: number): Dot => [(step + shiftX - 0.5) * RUN, (flight + shiftY - 0.5) * FLIGHT + (step + shiftX - 0.5) * rise];
    const boxed = (x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };

    const reachY = halfY + slope * halfX;
    const [firstStep, lastStep] = [-Math.ceil(halfX / RUN) - 1, Math.ceil(halfX / RUN) + 1];
    const wash = night ? 0.26 : 0.2;
    for (let flight = -Math.ceil(reachY / FLIGHT) - 1; flight <= Math.ceil(reachY / FLIGHT) + 1; flight++) {
      const dye = brights[mod(flight + Math.floor(firstFlight * 5), brights.length)];
      const wall = lerpColor(bg, dye, wash);
      const top = night ? light(look, lerpColor(bg, dye, 0.42), 0.1) : lerpColor(lerpColor(bg, dye, 0.06), pale, 0.5);
      const riser = lerpColor(wall, ink, night ? 0.45 : 0.2);
      const runner = brights[mod(flight * 2 + 1 + Math.floor(firstFlight * 5), brights.length)];
      const cloth = lerpColor(runner, bg, night ? 0.45 : 0.4);
      const edge = lerpColor(wall, ink, night ? 0.75 : 0.62);
      const rim = Math.max(0.0065, 1.3 / unit);
      ctx.lineJoin = 'round';
      const shown: number[] = [];
      for (let step = firstStep; step <= lastStep; step++) {
        const [x, y] = corner(flight, step);
        if (y - 0.6 > halfY || y + FLIGHT + rise + 0.2 < -halfY) continue;
        shown.push(step);
        // Front of the stairs, down to where the next flight hides it
        ctx.fillStyle = wall;
        ctx.fillRect(x - 0.5 / unit, y, RUN + 1 / unit, FLIGHT + rise + 0.02);
      }
      for (const step of shown) {
        const [x, y] = corner(flight, step);
        // Panel under each step
        const panel = (inset: number, color: string) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(x + inset, y + 0.045 + inset, RUN - inset * 2, FLIGHT, 0.02);
          ctx.fill();
        };
        panel(0.036, lerpColor(wall, ink, night ? 0.3 : 0.1));
        panel(0.046, lerpColor(wall, night ? ink : pale, night ? 0.14 : 0.3));
        // Board at the front edge
        ctx.fillStyle = lerpColor(wall, dye, 0.35);
        ctx.fillRect(x - 0.004, y, RUN + 0.008, 0.035);
      }
      for (const step of [...shown].reverse()) {
        const [x, y] = corner(flight, step);
        const quad = (color: string, ...points: Dot[]) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (const [px, py] of points) ctx.lineTo(px, py);
          ctx.closePath();
          ctx.fill();
        };
        const [bx, by] = BACK;
        const right = x + RUN;
        // Tread and the riser below it, with a carpet runner over both
        quad(top, [x, y], [x + bx, y + by], [right + bx, y + by], [right, y]);
        quad(riser, [right, y], [right + bx, y + by], [right + bx, y + by + rise], [right, y + rise]);
        const [p, q] = [0.22, 0.82];
        quad(cloth, [x + bx * p, y + by * p], [x + bx * q, y + by * q], [right + bx * q, y + by * q], [right + bx * p, y + by * p]);
        quad(lerpColor(cloth, ink, 0.28), [right + bx * p, y + by * p], [right + bx * q, y + by * q], [right + bx * q, y + by * q + rise], [right + bx * p, y + by * p + rise]);
        ctx.strokeStyle = lerpColor(cloth, pale, 0.6);
        ctx.lineWidth = 0.006;
        ctx.beginPath();
        for (const t of [p + 0.09, q - 0.09]) {
          ctx.moveTo(x + bx * t, y + by * t);
          ctx.lineTo(right + bx * t, y + by * t);
        }
        ctx.stroke();
        ctx.strokeStyle = edge;
        ctx.lineWidth = rim;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(right, y);
        ctx.lineTo(right, y + rise);
        ctx.moveTo(right, y);
        ctx.lineTo(right + bx, y + by);
        ctx.lineTo(right + bx, y + by + rise);
        ctx.moveTo(x + bx, y + by);
        ctx.lineTo(right + bx, y + by);
        ctx.stroke();
      }

      // ── What happens on the steps, in groups of five from the top down
      const spot = (step: number): Dot => {
        const [x, y] = corner(flight, step);
        return [x + RUN * 0.5 + BACK[0] * 0.5, y + BACK[1] * 0.42];
      };
      const shade = (step: number, rx: number, dx = 0) => {
        const [x, y] = spot(step);
        ctx.fillStyle = withAlpha(ink, night ? 0.42 : 0.24);
        ctx.beginPath();
        ctx.ellipse(x + dx + rx * 0.16, y + 0.006, rx, rx * 0.27, 0, 0, TAU);
        ctx.fill();
      };
      const radius = RING * springSize;
      for (let group = Math.floor(firstStep / 5) - 1; group <= Math.ceil(lastStep / 5); group++) {
        const random = place(1, flight, group);
        const [ringRoll, tint, skinRoll, hairRoll, roll, second, swap, lean, loose, odd] = rolls(random, 10);
        const at = (n: number) => group * 5 + n + mod(flight * 2, 5);
        const scheme = (offset: number): Pick<Coil, 'colors' | 'metal'> => {
          const kind = mod(Math.floor(firstColour * 3) + group + flight * 2 + offset, 3);
          if (kind === 0) return { colors: [look.metal], metal: true };
          if (kind === 1) return { colors: look.rainbow, metal: false };
          return { colors: [brights[mod(Math.floor(tint * 7) + offset, brights.length)]], metal: false };
        };
        const toys = [0, 2, 1].map((k) => brights[mod(Math.floor(second * 7) + k, brights.length)]);
        const inView = (step: number, reach = 0.5) => {
          const [x, y] = spot(step);
          return visible(x, y - 0.15, reach);
        };
        const arch = (from: number, to: number, size: number, offset: number) => {
          if (!inView(from, 0.75) && !inView(to, 0.75)) return;
          const [a, b] = [spot(from), spot(to)];
          const r = radius * size;
          shade(from, r * 1.1);
          shade(to, r * 1.1);
          const foot = 0.012;
          const high = (b[0] - a[0]) / 2 + (0.03 + 0.2 * stretch) * (to - from > 1 ? 0.7 : 1);
          const spine = archOver([a[0], a[1] - foot], [b[0], b[1] - foot], high);
          drawCoil(ctx, look, { spine, radius: r, rings: Math.round((32 + ringRoll * 6) * (to - from > 1 ? 1.3 : 1)), packed: 1.15 - stretch * 0.5, ...scheme(offset) });
        };
        const stack = (step: number, size: number, offset: number, tall: number, bend: number) => {
          if (!inView(step)) return;
          const [x, y] = spot(step);
          const r = radius * size;
          shade(step, r * 1.15);
          const spine = bezier([x, y - 0.012], [x, y - tall * 0.5], [x + bend * 0.25, y - tall * 0.85], [x + bend, y - tall]);
          drawCoil(ctx, look, { spine, radius: r, rings: Math.round(tall / (r * 0.24)), packed: 1.1, ...scheme(offset) });
        };
        const leaning = (step: number, size: number, offset: number) => {
          if (!inView(step)) return;
          const [x, y] = spot(step);
          const r = radius * size;
          shade(step, r * 1.15);
          const high = 0.23 + 0.14 * stretch;
          const spine = archOver([x - 0.06, y - 0.012], [x + 0.2, y - high * 0.42], high);
          drawCoil(ctx, look, { spine, radius: r, rings: 28, packed: 0.9, ...scheme(offset) });
        };
        const tangle = (step: number, offset: number) => {
          if (!inView(step)) return;
          const [x, y] = spot(step);
          shade(step, 0.13);
          const r = radius * 0.36;
          const loops = 3 + Math.floor(loose * 2);
          const size = 0.1 * springSize;
          const knot = Array.from({ length: loops * 6 + 1 }, (_, k): Dot => {
            const a = lean * TAU + (k / 6) * TAU;
            const out = size * (0.95 + 0.42 * Math.sin((k / (loops * 6)) * TAU * (loops + 0.5)));
            return [x + Math.cos(a) * out * 1.15 + (k / (loops * 6) - 0.5) * 0.07, y - size * 1.25 + Math.sin(a) * out * 0.86];
          });
          drawCoil(ctx, look, { spine: through(knot, 6), radius: r, rings: loops * 24, packed: 0.1, ...scheme(offset) });
        };
        const held = (step: number, offset: number) => {
          if (!inView(step, 0.7) && !inView(step + 1, 0.7)) return;
          const [cx, cy] = spot(step);
          const size = 0.42;
          const [x, y] = [cx - 0.06, cy + 0.008];
          shade(step, 0.1, -0.05);
          const [bx, by] = spot(step + 1);
          const r = radius * 0.86;
          shade(step + 1, r * 1.1);
          const hand: Dot = [x + HAND[0] * size + 0.02, y + HAND[1] * size];
          const spine = bezier([bx, by - 0.012], [bx + 0.01, by - 0.16], [hand[0] + 0.09, hand[1] - 0.02 - 0.1 * stretch], [hand[0], hand[1] + 0.005]);
          drawCoil(ctx, look, { spine, radius: r, rings: 24, packed: 0.9, ...scheme(offset) });
          boxed(x, y, size, (pen) => child(pen, toys, pick(look.skins, skinRoll), pick(look.hairs, hairRoll), roll));
        };
        const toy = (step: number, which: number) => {
          if (!inView(step)) return;
          const [x, y] = spot(step);
          const kind = Math.floor(which * 4);
          shade(step, 0.1);
          const size = kind === 2 ? 0.2 : 0.215;
          boxed(x, y + 0.012, size, (pen) => {
            if (kind === 1) beachBall(pen, toys, roll);
            else if (kind === 2) toyCar(pen, toys);
            else blockPile(pen, toys, roll);
          });
        };
        const cat = (step: number, back: boolean) => {
          if (!inView(step)) return;
          const [x, y] = spot(step);
          shade(step, 0.12);
          boxed(x, y + 0.01, 0.29, (pen) => startledCat(pen, toys[0]), back);
        };
        const acts: readonly (() => void)[] = [
          () => {
            arch(at(0), at(1), 1.12, 0);
            cat(at(2), swap < 0.7);
            arch(at(3), at(4), 0.86, 1);
          },
          () => {
            held(at(0), 0);
            toy(at(2), odd);
            arch(at(3), at(4), 1.05, 2);
          },
          () => {
            stack(at(0), 0.95, 1, 0.12 + loose * 0.14, (lean - 0.5) * 0.06);
            arch(at(1), at(3), 1.08, 0);
            toy(at(4), odd);
          },
          () => {
            leaning(at(0), 1.0, 2);
            tangle(at(1), 0);
            toy(at(2), odd);
            arch(at(3), at(4), 1.1, 1);
          },
        ];
        acts[mod(Math.floor(firstGroup * 4) + group + flight * 2, 4)]();
      }
    }
    ctx.restore();
  },
};
