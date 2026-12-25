import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  pictureTest,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bowlSize', label: 'Bowl Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'skaters', label: 'Skaters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'trails', label: 'Skating Lines', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Distances between the middles of two bowls, in shares of the canvas's short side. */
const COL = 1.04;
const ROW = 0.62;
const BOWL = 0.375;
/** The park is seen from above at a slant: how much of a depth on the ground is left, and of a height. */
const FLAT = 0.74;
const UP = 0.66;
const DEPTH = 0.17;
/** Share of the radius that the curved wall takes */
const WALL = 0.46;
/** Where shadows fall */
const SUN: Dot = [0.62, 0.78];

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  brights: string[];
  concrete: string;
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
/** Joint of a two-part limb that reaches from `a` to `b`. `side` says to which side it bends. */
function joint(a: Dot, b: Dot, first: number, second: number, side: number): { joint: Dot; end: Dot } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const real = Math.hypot(dx, dy) || 0.001;
  const far = Math.min(real, (first + second) * 0.995);
  const [ux, uy] = [dx / real, dy / real];
  const along = (first * first - second * second + far * far) / (2 * far);
  const out = Math.sqrt(Math.max(0, first * first - along * along)) * side;
  return { joint: [a[0] + ux * along - uy * out, a[1] + uy * along + ux * out], end: [a[0] + ux * far, a[1] + uy * far] };
}

/** Two circles and the skin around them */
function traceCapsule(ctx: Ctx, a: Dot, ra: number, b: Dot, rb: number) {
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 0.001;
  const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const open = Math.acos(Math.max(-1, Math.min(1, (ra - rb) / far)));
  ctx.moveTo(a[0] + Math.cos(way + open) * ra, a[1] + Math.sin(way + open) * ra);
  ctx.arc(a[0], a[1], ra, way + open, way + TAU - open);
  ctx.arc(b[0], b[1], rb, way - open, way + open);
  ctx.closePath();
}

// ── Bowls ───────────────────────────────────────────────────────────────────

interface Bowl {
  x: number;
  y: number;
  r: number;
  /** Two and three lobes, and which way they point */
  waist: number;
  clover: number;
  turn: number;
}

const reachOf = ({ r, waist, clover, turn }: Bowl, a: number) => r * (1 + waist * Math.cos(2 * (a - turn)) + clover * Math.cos(3 * (a - turn)) + 0.06 * Math.cos(a - turn));

/** Depth of the bowl at a share of the way to the edge: a quarter circle, then flat */
function depthAt(share: number): number {
  if (share >= 1) return 0;
  const cos = 1 - (1 - share) / WALL;
  return cos <= 0 ? DEPTH : DEPTH * Math.sqrt(1 - cos * cos);
}

function onBowl(bowl: Bowl, share: number, a: number): Dot {
  const r = reachOf(bowl, a) * share;
  return [bowl.x + Math.cos(a) * r, bowl.y + Math.sin(a) * r * FLAT + depthAt(share) * UP * (bowl.r / BOWL)];
}

function traceBowl(ctx: Ctx, bowl: Bowl, share: number, steps: number, grow = 0) {
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * TAU;
    const [x, y] = onBowl(bowl, share, a);
    if (i === 0) ctx.moveTo(x + Math.cos(a) * grow, y + Math.sin(a) * grow * FLAT);
    else ctx.lineTo(x + Math.cos(a) * grow, y + Math.sin(a) * grow * FLAT);
  }
  ctx.closePath();
}

function drawBowl(ctx: Ctx, look: Look, bowl: Bowl, paint: string, tile: string, unit: number) {
  const { ink, pale, concrete, metal } = look;
  const steps = bowl.r * unit > 90 ? 72 : 40;
  const thin = 1 / unit;
  const fill = (color: string | CanvasGradient, share: number, grow = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    traceBowl(ctx, bowl, share, steps, grow);
    ctx.fill();
  };
  // Apron and edge
  fill(lerpColor(concrete, ink, 0.3), 1, 0.062);
  fill(lerpColor(concrete, pale, 0.5), 1, 0.056);
  fill(lerpColor(ink, metal, 0.12), 1, 0.017);

  ctx.save();
  ctx.beginPath();
  traceBowl(ctx, bowl, 1, steps);
  ctx.clip();
  const bands = 9;
  const span = bowl.r * 1.2;
  for (let k = 0; k <= bands; k++) {
    const turn = (k / bands) * (Math.PI / 2);
    const share = 1 - WALL * (1 - Math.cos(turn));
    const steep = Math.cos(turn) ** 0.8;
    const drop = depthAt(share) * UP * (bowl.r / BOWL);
    const shade = ctx.createLinearGradient(bowl.x - SUN[0] * span * share, bowl.y + drop - SUN[1] * span * share * FLAT, bowl.x + SUN[0] * span * share, bowl.y + drop + SUN[1] * span * share * FLAT);
    shade.addColorStop(0, lerpColor(paint, ink, 0.1 + 0.5 * steep));
    shade.addColorStop(0.5, lerpColor(paint, ink, 0.1 + 0.08 * steep));
    shade.addColorStop(1, lerpColor(paint, pale, 0.08 + 0.52 * steep));
    fill(shade, share);
    if (k === 1 && unit * bowl.r > 40) {
      // One row of tiles below the edge
      const tiles = Math.round((bowl.r * TAU) / 0.036);
      const low = 1 - WALL * (1 - Math.cos((Math.PI / 2) * 0.23));
      for (let i = 0; i < tiles; i += 2) {
        const [a, b] = [(i / tiles) * TAU, ((i + 1) / tiles) * TAU];
        const lit = (Math.cos(a) * SUN[0] + Math.sin(a) * SUN[1] + 1) / 2;
        ctx.fillStyle = lerpColor(lerpColor(tile, ink, 0.42), tile, lit);
        ctx.beginPath();
        ctx.moveTo(...onBowl(bowl, share, a));
        ctx.lineTo(...onBowl(bowl, share, b));
        ctx.lineTo(...onBowl(bowl, low, b));
        ctx.lineTo(...onBowl(bowl, low, a));
        ctx.fill();
      }
    }
  }
  // Drain
  ctx.fillStyle = withAlpha(ink, 0.45);
  ctx.beginPath();
  ctx.ellipse(bowl.x, bowl.y + DEPTH * UP * (bowl.r / BOWL), 0.016, 0.012, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  // Metal edge with a bright upper side
  ctx.lineJoin = 'round';
  ctx.beginPath();
  traceBowl(ctx, bowl, 1, steps);
  ctx.strokeStyle = lerpColor(ink, metal, 0.1);
  ctx.lineWidth = Math.max(0.021, 3 * thin);
  ctx.stroke();
  ctx.strokeStyle = metal;
  ctx.lineWidth = Math.max(0.012, 1.4 * thin);
  ctx.stroke();
  if (unit > 200) {
    ctx.strokeStyle = lerpColor(metal, pale, 0.85);
    ctx.lineWidth = 0.004;
    ctx.save();
    ctx.translate(-0.002, -0.003);
    ctx.stroke();
    ctx.restore();
  }
}

// ── The lines that skaters leave ────────────────────────────────────────────

interface Step {
  x: number;
  y: number;
  /** Inside the bowl, where the near edge may hide it */
  inside: boolean;
}

/** A ribbon through the steps, thin at its old end */
function drawTrail(ctx: Ctx, steps: readonly Step[], width: number, color: string, unit: number, keep: (inside: boolean) => boolean) {
  const n = steps.length;
  const [left, right]: [Dot[], Dot[]] = [[], []];
  const flush = () => {
    if (left.length > 1) {
      ctx.beginPath();
      for (const p of left) ctx.lineTo(...p);
      for (const p of right.reverse()) ctx.lineTo(...p);
      ctx.closePath();
      ctx.fill();
    }
    left.length = 0;
    right.length = 0;
  };
  ctx.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const [a, b] = [steps[Math.max(0, i - 1)], steps[Math.min(n - 1, i + 1)]];
    const far = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const half = Math.max(0.4 / unit, (width / 2) * Math.min(1, 0.2 + (i / n) * 3));
    const [nx, ny] = [(-(b.y - a.y) / far) * half, ((b.x - a.x) / far) * half * 0.85];
    if (keep(steps[i].inside)) {
      left.push([steps[i].x + nx, steps[i].y + ny]);
      right.push([steps[i].x - nx, steps[i].y - ny]);
    } else flush();
  }
  flush();
}

/** Smooth way through the points */
function through(points: readonly Dot[], per: number): Dot[] {
  const line: Dot[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const at = (n: 0 | 1) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t * t * t);
      line.push([at(0), at(1)]);
    }
  }
  return line;
}

/** Takes the corners out of a line that crosses the edge or the foot of a wall */
function softened(steps: readonly Step[], passes = 6): Step[] {
  let line = [...steps];
  for (let pass = 0; pass < passes; pass++) {
    line = line.map((step, i) => {
      const [a, b] = [line[i - 1], line[i + 1]];
      return a && b ? { ...step, x: (a.x + 2 * step.x + b.x) / 4, y: (a.y + 2 * step.y + b.y) / 4 } : step;
    });
  }
  return line;
}

const inBowl = (bowl: Bowl, [px, py]: Dot): Step => {
  const share = Math.hypot(px, py);
  const [x, y] = onBowl(bowl, share, Math.atan2(py, px));
  return { x, y, inside: share < 1 };
};

/**
 * Round swings from wall to wall that end high on the wall at angle `end`.
 * Two circles that turn against each other draw them; the start comes in over the edge.
 */
function swingsOf(bowl: Bowl, end: number, way: number, swings: number, lobes: number): Step[] {
  const total = (swings * TAU) / (1 + lobes);
  const lead = 0.85;
  const n = swings * 40 + 14;
  const line = Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n - 1) * (total + lead);
    const out = 1 + 0.95 * Math.max(0, (-t - total) / lead) ** 1.4;
    const [a, b] = [end + way * t, end - way * t * lobes];
    return inBowl(bowl, [(Math.cos(a) * 0.61 + Math.cos(b) * 0.23) * out, (Math.sin(a) * 0.61 + Math.sin(b) * 0.23) * out]);
  });
  return softened(line);
}

const mark = (share: number, a: number): Dot => [Math.cos(a) * share, Math.sin(a) * share];

// ── Skaters, one unit tall when upright. The middle of the board is at (0, 0). ──

interface Rider {
  skin: string;
  hair: string;
  shirt: string;
  trim: string;
  pants: string;
  shoe: string;
  hat: string;
  board: string;
  kind: number;
}

interface Pose {
  hip: Dot;
  lean: number;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  elbows?: readonly [number, number];
  knees?: readonly [number, number];
  tilt?: number;
  gaze: number;
  board?: boolean;
}

const CARVE: Pose = { hip: [-0.03, -0.33], lean: 0.3, hands: [[-0.36, -0.36], [0.42, -0.56]], feet: [[-0.19, -0.085], [0.17, -0.085]], gaze: 1 };
const CRUISE: Pose = { hip: [0, -0.4], lean: -0.08, hands: [[-0.34, -0.5], [0.33, -0.42]], feet: [[-0.15, -0.085], [0.14, -0.085]], gaze: 1 };
const LOW: Pose = { hip: [-0.06, -0.24], lean: 0.5, hands: [[-0.33, -0.5], [0.36, -0.16]], feet: [[-0.2, -0.085], [0.18, -0.085]], gaze: 1 };
const PUSH: Pose = { hip: [0.03, -0.42], lean: 0.34, hands: [[-0.2, -0.42], [0.44, -0.5]], feet: [[-0.34, -0.02], [0.1, -0.085]], knees: [1, 1], gaze: 1 };
const GRAB: Pose = { hip: [0.02, -0.2], lean: -0.34, hands: [[-0.42, -0.66], [0.12, -0.04]], feet: [[-0.18, -0.07], [0.17, -0.07]], elbows: [1, 1], tilt: -0.3, gaze: -1 };
const FLY: Pose = { hip: [0, -0.28], lean: 0.12, hands: [[-0.42, -0.6], [0.44, -0.64]], feet: [[-0.19, -0.075], [0.17, -0.075]], tilt: -0.22, gaze: 1 };
const SIT: Pose = { hip: [0, -0.02], lean: 0, hands: [[-0.17, 0.0], [0.18, 0.0]], feet: [[-0.1, 0.35], [0.08, 0.36]], elbows: [1, -1], knees: [1, -1], gaze: 0, board: false };
const CHEER: Pose = { hip: [0, -0.02], lean: 0.08, hands: [[-0.25, -0.52], [0.18, 0.0]], feet: [[-0.09, 0.35], [0.11, 0.34]], elbows: [1, -1], knees: [1, -1], gaze: 0, board: false };

function drawBoard(pen: Pen, deck: string, wheel: string, under = false) {
  const { look } = pen;
  for (const x of [-0.17, 0.17]) {
    pen.box(look.metal, x - 0.025, -0.045, 0.05, 0.03, 0.008, 0.014);
    pen.ball(wheel, x, -0.02, 0.032, 0.032, 0, 0.018);
    pen.disc(look.ink, x, -0.02, 0.01);
  }
  pen.form(deck, (c) => {
    c.moveTo(-0.3, -0.1);
    c.quadraticCurveTo(-0.24, -0.052, -0.18, -0.05);
    c.lineTo(0.18, -0.05);
    c.quadraticCurveTo(0.24, -0.052, 0.3, -0.1);
    c.quadraticCurveTo(0.33, -0.105, 0.325, -0.08);
    c.quadraticCurveTo(0.26, under ? 0.0 : -0.024, 0.18, under ? 0.0 : -0.02);
    c.lineTo(-0.18, under ? 0.0 : -0.02);
    c.quadraticCurveTo(-0.26, under ? 0.0 : -0.024, -0.325, -0.08);
    c.quadraticCurveTo(-0.33, -0.105, -0.3, -0.1);
  }, 0.02);
}

function drawRider(pen: Pen, who: Rider, pose: Pose) {
  const { ctx, look } = pen;
  const rim = 0.022;
  const { hip, lean, gaze: g } = pose;
  const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
  const at = (up: number, side: number): Dot => [hip[0] + up * sin + side * cos, hip[1] - up * cos + side * sin];
  const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
  const bone = (color: string, a: Dot, ra: number, b: Dot, rb: number) => pen.form(color, (c) => traceCapsule(c, a, ra, b, rb), rim);
  const cover = (color: string, a: Dot, ra: number, b: Dot, rb: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    traceCapsule(ctx, a, ra, b, rb);
    ctx.fill();
  };
  const tilt = pose.tilt ?? 0;
  const tilted = ([x, y]: Dot): Dot => [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)];
  if (pose.board !== false) {
    ctx.save();
    ctx.rotate(tilt);
    drawBoard(pen, who.board, contrastingColor(who.board, [look.pale, look.ink], 1.4), tilt !== 0);
    ctx.restore();
  }
  const long = who.kind % 2 === 0;
  // Legs
  for (const i of [0, 1]) {
    const side = i ? 1 : -1;
    const from = at(0, side * 0.055);
    const foot = pose.board === false ? pose.feet[i] : tilted(pose.feet[i]);
    const { joint: knee, end } = joint(from, foot, 0.21, 0.21, pose.knees?.[i] ?? -side);
    bone(long ? who.pants : who.skin, knee, long ? 0.056 : 0.042, between(knee, end, 0.86), long ? 0.05 : 0.034);
    const point = (pose.board === false ? 0.5 : 0) + tilt;
    const way = pose.board === false ? side : g || 1;
    bone(who.shoe, [end[0] - way * 0.02, end[1] - 0.012], 0.036, [end[0] + way * 0.05 * Math.cos(point), end[1] + 0.05 * Math.sin(point) * way * (pose.board === false ? side : 1)], 0.028);
    if (!long) pen.line(look.pale, 0.03, between(knee, end, 0.74), between(knee, end, 0.8));
    bone(who.pants, from, 0.074, knee, 0.06);
    if (long) cover(who.pants, between(knee, from, 0.25), 0.058, between(knee, end, 0.3), 0.053);
    else {
      pen.ball(who.trim, knee[0], knee[1] + 0.012, 0.034, 0.03, 0, rim * 0.8);
    }
  }
  pen.form(who.pants, (c) => traceCapsule(c, at(0.01, -0.035), 0.075, at(0.01, 0.035), 0.075), rim);

  // Body
  const T = 0.27;
  bone(who.skin, at(T - 0.02, 0), 0.042, at(T + 0.06, 0), 0.038);
  const shirt = (c: Ctx) => {
    c.moveTo(...at(T + 0.015, -0.055));
    c.quadraticCurveTo(...at(T + 0.01, -0.125), ...at(T - 0.04, -0.13));
    c.quadraticCurveTo(...at(0.1, -0.115), ...at(0.0, -0.115));
    c.quadraticCurveTo(...at(-0.03, 0), ...at(0.0, 0.115));
    c.quadraticCurveTo(...at(0.1, 0.115), ...at(T - 0.04, 0.13));
    c.quadraticCurveTo(...at(T + 0.01, 0.125), ...at(T + 0.015, 0.055));
    c.quadraticCurveTo(...at(T - 0.03, 0), ...at(T + 0.015, -0.055));
  };
  pen.form(who.shirt, shirt, rim);
  ctx.save();
  ctx.beginPath();
  shirt(ctx);
  ctx.clip();
  if (who.kind % 4 === 0) for (const up of [0.06, 0.13, 0.2]) pen.line(who.trim, 0.03, at(up, -0.15), at(up, 0.15));
  else if (who.kind % 4 === 1) pen.line(who.trim, 0.075, at(0.14, -0.15), at(0.14, 0.15));
  else if (who.kind % 4 === 2) pen.poly(who.trim, [at(0.2, 0.0), at(0.13, 0.05), at(0.06, 0.0), at(0.13, -0.05)], 0.001);
  else {
    // Hooded top with a front pocket
    pen.line(deep(look, who.shirt, 0.4), 0.014, at(0.09, -0.06), at(0.09, 0.06), at(0.03, 0.09));
    pen.line(look.pale, 0.012, at(T, -0.025), at(T - 0.09, -0.03));
    pen.line(look.pale, 0.012, at(T, 0.025), at(T - 0.08, 0.03));
  }
  pen.facet(withAlpha(look.ink, 0.14), at(T, 0.07), at(T, 0.2), at(-0.05, 0.2), at(-0.05, 0.045));
  ctx.restore();

  // Arms
  for (const i of [0, 1]) {
    const side = i ? 1 : -1;
    const from = at(T - 0.035, side * 0.096);
    const { joint: elbow, end } = joint(from, pose.hands[i], 0.165, 0.165, pose.elbows?.[i] ?? (pose.hands[i][1] < from[1] ? -side : side));
    const sleeve = who.kind % 4 === 3 || who.kind % 3 === 0;
    bone(sleeve ? who.shirt : who.skin, elbow, sleeve ? 0.044 : 0.034, between(elbow, end, 0.9), sleeve ? 0.036 : 0.027);
    pen.ball(who.skin, ...end, 0.038, 0.034, 0, rim);
    bone(who.shirt, from, 0.054, sleeve ? elbow : between(from, elbow, 0.65), sleeve ? 0.044 : 0.05);
    cover(sleeve ? who.shirt : who.skin, sleeve ? between(elbow, from, 0.25) : between(from, elbow, 0.9), sleeve ? 0.043 : 0.034, between(elbow, end, 0.3), sleeve ? 0.041 : 0.031);
  }

  // Head
  const [hx, hy] = at(T + 0.135, g * 0.01);
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(lean * 0.4);
  const style = who.kind % 5;
  if (style === 1 || style === 3) for (const side of [-1, 1]) pen.box(who.hair, side * 0.092 - 0.034, -0.06, 0.068, style === 1 ? 0.22 : 0.17, 0.034, rim);
  pen.ball(who.skin, 0, 0, 0.1, 0.105, 0, rim);
  if (g !== 0) pen.ball(who.skin, -g * 0.095, 0.015, 0.02, 0.024, 0, rim * 0.7);
  const f = g * 0.032;
  for (const x of [-0.036, 0.036]) pen.disc(look.ink, f + x, 0.012, 0.011, 0.016);
  pen.arc(deep(look, who.skin, 0.62), 0.011, f + g * 0.006, 0.034, 0.028, 0.15 * Math.PI, 0.85 * Math.PI);
  if (style === 0 || style === 3) {
    // Helmet with a strap
    pen.line(look.ink, 0.01, [-0.088, -0.01], [-0.04, 0.095], [0.05, 0.092], [0.088, -0.01]);
    pen.form(who.hat, (c) => {
      c.moveTo(-0.118, -0.016);
      c.bezierCurveTo(-0.135, -0.17, 0.135, -0.17, 0.118, -0.016);
      c.quadraticCurveTo(0, -0.045, -0.118, -0.016);
    }, rim);
    for (const x of [-0.045, 0, 0.045]) pen.line(deep(look, who.hat, 0.55), 0.014, [x, -0.11], [x * 1.2, -0.07]);
  } else if (style === 2 || style === 4) {
    // Cap
    pen.form(who.hat, (c) => {
      c.moveTo(-0.106, -0.03);
      c.bezierCurveTo(-0.115, -0.15, 0.115, -0.15, 0.106, -0.03);
      c.closePath();
    }, rim);
    const way = g || 1;
    pen.form(deep(look, who.hat, 0.25), (c) => {
      c.moveTo(-way * 0.02, -0.042);
      c.quadraticCurveTo(way * 0.13, -0.065, way * 0.185, -0.024);
      c.quadraticCurveTo(way * 0.08, -0.018, -way * 0.02, -0.02);
      c.closePath();
    }, rim * 0.8);
  } else {
    pen.form(who.hair, (c) => {
      c.moveTo(-0.108, 0.02);
      c.bezierCurveTo(-0.125, -0.15, 0.125, -0.15, 0.108, 0.02);
      c.quadraticCurveTo(0.08, -0.05, g * 0.05, -0.052);
      c.quadraticCurveTo(-0.07, -0.05, -0.108, 0.02);
    }, rim);
    pen.line(who.hat, 0.028, [-0.1, -0.055], [0, -0.078], [0.1, -0.055]);
  }
  ctx.restore();
}

// ── Things to ride on, about one unit wide. The middle of the front edge is at (0, 0). ──

/** Outline of a mini ramp from the side: platform, curve, flat, curve, platform */
const RAMP: readonly Dot[] = (() => {
  const half: Dot[] = [[0.5, 0.25], [0.41, 0.25]];
  for (let i = 1; i <= 9; i++) {
    const a = (i / 9) * (Math.PI / 2);
    half.push([0.41 - 0.25 * (1 - Math.cos(a)), 0.25 - 0.25 * Math.sin(a) + 0.0]);
  }
  return [...half.map(([x, y]): Dot => [-x, -y - 0.03]), ...[...half].reverse().map(([x, y]): Dot => [x, -y - 0.03])];
})();

function drawRamp(pen: Pen, paint: string, wood: string) {
  const { look } = pen;
  const back = 0.34;
  const edge: Dot[] = RAMP.map(([x, y]) => [x, y]);
  pen.poly(paint, [...edge, ...[...edge].reverse().map(([x, y]): Dot => [x, y - back])], 0.018);
  for (let i = 0; i + 1 < edge.length; i++) {
    const [a, b] = [edge[i], edge[i + 1]];
    const slope = (b[1] - a[1]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    const color = slope > 0 ? lerpColor(paint, look.pale, slope * 0.5) : lerpColor(paint, look.ink, -slope * 0.5);
    pen.facet(color, a, b, [b[0], b[1] - back], [a[0], a[1] - back]);
    pen.line(color, 0.004, a, [a[0], a[1] - back]);
  }
  for (const i of [6, 11, 15]) pen.line(withAlpha(look.ink, 0.16), 0.006, edge[i], [edge[i][0], edge[i][1] - back]);
  // Side of the ramp with its beams
  pen.poly(deep(look, wood, 0.2), [[-0.5, 0], ...edge, [0.5, 0]], 0.018);
  for (const side of [-1, 1]) {
    pen.poly(deep(look, wood, 0.55), [[side * 0.47, -0.03], [side * 0.47, -0.25], [side * 0.4, -0.25], [side * 0.36, -0.14], [side * 0.28, -0.05], [side * 0.27, -0.03]], 0.001);
    pen.line(wood, 0.018, [side * 0.46, -0.24], [side * 0.3, -0.04]);
    for (const y of [0, -back]) pen.ball(look.metal, side * 0.41, -0.283 + y, 0.015, 0.015, 0, 0.012);
    pen.line(deep(look, look.metal, 0.75), 0.03, [side * 0.41, -0.283], [side * 0.41, -0.283 - back]);
    pen.line(look.metal, 0.018, [side * 0.41, -0.283], [side * 0.41, -0.283 - back]);
  }
}

/** A flat box with sloping sides and a rail along its top */
function drawFunBox(pen: Pen, paint: string, stripe: string) {
  const { look } = pen;
  const [low, high]: [Dot[], Dot[]] = [
    [[-0.5, 0], [0.5, 0], [0.42, -0.38], [-0.42, -0.38]],
    [[-0.25, -0.2], [0.25, -0.2], [0.23, -0.39], [-0.23, -0.39]],
  ];
  pen.poly(paint, low, 0.02);
  pen.facet(light(look, paint, 0.42), low[0], high[0], high[3], low[3]);
  pen.facet(deep(look, paint, 0.38), low[1], high[1], high[2], low[2]);
  pen.facet(deep(look, paint, 0.14), low[0], low[1], high[1], high[0]);
  pen.poly(light(look, paint, 0.22), high, 0.012);
  for (const t of [0.25, 0.75]) pen.facet(stripe, [mix(-0.5, 0.5, t) - 0.045, 0], [mix(-0.5, 0.5, t) + 0.045, 0], [mix(-0.25, 0.25, t) + 0.026, -0.2], [mix(-0.25, 0.25, t) - 0.026, -0.2]);
  drawRail(pen, [[-0.36, -0.3], [0.36, -0.3]], 0.12);
}

function drawRail(pen: Pen, feet: readonly [Dot, Dot], tall: number) {
  const { look } = pen;
  const top = feet.map(([x, y]): Dot => [x, y - tall]);
  const posts = [0.12, 0.88].map((t) => [mix(feet[0][0], feet[1][0], t), mix(feet[0][1], feet[1][1], t)] as const);
  for (const [width, color] of [[0.036, deep(look, look.metal, 0.78)], [0.02, look.metal]] as const) {
    for (const [x, y] of posts) pen.line(color, width, [x, y], [x, y - tall]);
    pen.line(color, width, top[0], top[1]);
  }
}

/** Five steps with a rail down the middle */
function drawStairs(pen: Pen, paint: string, wood: string) {
  const { look } = pen;
  const [n, rise, tread] = [5, 0.05, 0.046];
  pen.box(light(look, look.concrete, 0.3), -0.42, -0.66, 0.84, 0.22, 0, 0.02);
  for (let i = n - 1; i >= 0; i--) {
    const y = -i * (rise + tread);
    pen.box(light(look, look.concrete, 0.62), -0.36, y - rise - tread, 0.72, tread + 0.004, 0, 0.012);
    pen.box(deep(look, paint, 0.16), -0.36, y - rise, 0.72, rise, 0, 0.012);
    pen.flat(light(look, paint, 0.55), -0.355, y - rise, 0.71, 0.012);
  }
  for (const side of [-1, 1]) {
    pen.poly(deep(look, wood, 0.1), [[side * 0.36, 0], [side * 0.46, 0], [side * 0.46, -0.6], [side * 0.36, -0.6]], 0.018);
    pen.facet(light(look, wood, 0.4), [side * 0.36, -0.06], [side * 0.46, -0.06], [side * 0.46, -0.6], [side * 0.36, -0.6]);
  }
  const posts: Dot[] = [[0, -0.02], [0, -0.5]];
  for (const [width, color] of [[0.036, deep(look, look.metal, 0.78)], [0.02, look.metal]] as const) {
    for (const [x, y] of posts) pen.line(color, width, [x, y], [x, y - 0.13]);
    pen.line(color, width, [0, 0.02 - 0.13], [0, -0.55 - 0.13]);
  }
}

type Filler = (pen: Pen, color: string, second: string, leaf: string) => void;

const FILLERS: readonly Filler[] = [
  // Tree in a round tub
  (pen, color, _second, leaf) => {
    const { look } = pen;
    pen.box(color, -0.2, -0.22, 0.4, 0.22, [0.02, 0.02, 0.1, 0.1], 0.035);
    pen.ball(light(look, color, 0.4), 0, -0.22, 0.22, 0.07, 0, 0.035);
    pen.disc(look.ink, 0, -0.22, 0.16, 0.045);
    pen.line(deep(look, leaf, 0.7), 0.06, [0, -0.22], [0.01, -0.5]);
    pen.form(leaf, (c) => {
      for (const [x, y, r] of [[-0.17, -0.56, 0.17], [0.18, -0.58, 0.16], [0, -0.78, 0.2], [0.02, -0.55, 0.17]]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0.04);
    for (const [x, y, r] of [[-0.18, -0.62, 0.07], [0.0, -0.84, 0.09], [0.16, -0.64, 0.06]]) pen.disc(light(look, leaf, 0.32), x, y, r, r * 0.8);
  },
  // Cone
  (pen, color) => {
    const { look } = pen;
    pen.box(deep(look, color, 0.25), -0.24, -0.09, 0.48, 0.09, 0.03, 0.035);
    pen.poly(color, [[-0.16, -0.08], [-0.04, -0.52], [0.04, -0.52], [0.16, -0.08]], 0.035);
    pen.facet(look.pale, [-0.12, -0.22], [-0.085, -0.35], [0.085, -0.35], [0.12, -0.22]);
  },
  // Music player
  (pen, color, second) => {
    const { look } = pen;
    pen.arc(deep(look, look.metal, 0.6), 0.04, 0, -0.36, 0.17, Math.PI, TAU);
    pen.box(color, -0.42, -0.42, 0.84, 0.42, 0.06, 0.035);
    for (const x of [-0.24, 0.24]) {
      pen.ball(look.pale, x, -0.19, 0.145, 0.145, 0, 0.028);
      pen.disc(look.ink, x, -0.19, 0.095);
      pen.disc(second, x, -0.19, 0.045);
    }
    pen.flat(second, -0.07, -0.34, 0.14, 0.09, 0.02);
    pen.flat(look.pale, -0.07, -0.21, 0.14, 0.04, 0.01);
  },
  // Rucksack and bottle
  (pen, color, second) => {
    const { look } = pen;
    pen.box(color, -0.24, -0.5, 0.42, 0.5, [0.16, 0.16, 0.05, 0.05], 0.035);
    pen.box(deep(look, color, 0.22), -0.18, -0.25, 0.3, 0.2, 0.05, 0.026);
    pen.line(second, 0.03, [-0.18, -0.33], [0.12, -0.33]);
    pen.arc(deep(look, color, 0.6), 0.035, -0.03, -0.5, 0.06, Math.PI, TAU);
    pen.box(look.metal, 0.24, -0.3, 0.12, 0.3, 0.03, 0.03);
    pen.flat(second, 0.255, -0.2, 0.09, 0.09);
    pen.box(second, 0.265, -0.36, 0.07, 0.06, 0.015, 0.025);
  },
];

// scheme-mode: overlay — painted bowls, ramps and bright skating lines lie on concrete in tones of the background colour
export const skateparkBowlLines: PatternGenerator = {
  name: 'skatepark-bowl-lines',
  displayName: 'Skatepark Bowl Lines',
  description:
    'A concrete skatepark from above at a slant: kidney and clover bowls with shaded walls, tiles and metal edges, a mini ramp, stairs and rails, and skaters who carve, fly and grind at the end of long sweeping coloured lines. Skateboard, street sport.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bowlSize = getParam(options, paramDefs, 'bowlSize');
    const skaters = getParam(options, paramDefs, 'skaters');
    const trails = getParam(options, paramDefs, 'trails');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single ? [0.5, 0.2, 0.68].map((by) => lerpColor(ink, pale, by)) : strong;
    const warm = hasWarmth(fgColors) && !single;
    const concrete = lerpColor(bg, night ? pale : ink, night ? 0.13 : 0.09);
    const look: Look = { bg, ink, pale, metal: lerpColor(ink, pale, 0.78), brights, concrete };
    const skins = warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : [0.9, 0.66, 0.78].map((by) => lerpColor(ink, pale, by));
    const hairs = warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : [0.08, 0.3, 0.02].map((by) => lerpColor(ink, pale, by));
    const leaf = single ? brights[0] : nearestHue(brights, 130);
    const wood = warm ? '#cf9a5e' : lerpColor(ink, pale, 0.7);
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstColour, firstStreet, firstPose] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const thin = 1 / unit;
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };
    const shadow = (x: number, y: number, rx: number, ry: number, turn = 0, alpha = 0.26) => {
      ctx.fillStyle = withAlpha(ink, night ? alpha * 1.6 : alpha);
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
      ctx.fill();
    };

    // ── Concrete slabs
    const [slabX, slabY] = [COL / 3, ROW / 2];
    for (let j = Math.floor(-halfY / slabY) - 1; j * slabY < halfY + slabY; j++) {
      for (let i = Math.floor(-halfX / slabX) - 1; i * slabX < halfX + slabX; i++) {
        const [tone] = rolls(place(1, i, j), 1);
        const [x, y] = [(i + shiftX) * slabX, (j + shiftY) * slabY];
        ctx.fillStyle = lerpColor(concrete, tone < 0.5 ? ink : pale, Math.abs(tone - 0.5) * (night ? 0.12 : 0.18));
        ctx.fillRect(x, y, slabX + thin, slabY + thin);
        ctx.fillStyle = withAlpha(ink, night ? 0.5 : 0.2);
        ctx.fillRect(x, y, slabX, Math.max(0.0035, 0.7 * thin));
        ctx.fillRect(x, y, Math.max(0.0035, 0.7 * thin), slabY);
      }
    }

    interface Spot {
      i: number;
      j: number;
      x: number;
      y: number;
      street: boolean;
      bowl: Bowl;
      color: string;
      index: number;
    }
    const spots: Spot[] = [];
    const [rows, cols] = [Math.ceil(halfY / ROW) + 2, Math.ceil(halfX / COL) + 2];
    const spotAt = (i: number, j: number): Dot => [(i + shiftX - 0.5 + mod(j, 2) * 0.5) * COL, (j + (shiftY - 0.5) * 0.8) * ROW];
    // A bowl with somebody in it lies nearest to the middle.
    const [homeI, homeJ] = [-1, 0, 1]
      .flatMap((j) => [-1, 0, 1].map((i): Dot => [i, j]))
      .reduce((best, spot) => (Math.hypot(...spotAt(...spot)) < Math.hypot(...spotAt(...best)) ? spot : best));
    const firstPlaza = 1 + Math.floor(firstStreet * 2) - homeI - homeJ;
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const [dx, dy, size, shape, turn] = rolls(place(2, i, j), 5);
        const [x, y] = [spotAt(i, j)[0] + (dx - 0.5) * 0.08, spotAt(i, j)[1] + (dy - 0.5) * 0.04];
        if (!visible(x, y, 0.75)) continue;
        const street = mod(i + j + firstPlaza, 3) === 0;
        const form = Math.floor(shape * 3);
        const index = Math.floor(firstColour * 11) + i * 2 + j;
        spots.push({
          i,
          j,
          x,
          y,
          street,
          index,
          color: brights[mod(index, brights.length)],
          bowl: { x, y: y - 0.03, r: BOWL * bowlSize * (0.86 + size * 0.14), waist: [0.27, 0.06, 0.2][form], clover: [0, 0.17, 0.1][form], turn: form === 1 ? turn * TAU : (turn - 0.5) * 0.9 + (turn < 0.5 ? 0 : Math.PI) },
        });
      }
    }

    // ── Bowls
    for (const { street, bowl, color, index } of spots) {
      if (street) continue;
      const paint = lerpColor(color, concrete, single ? 0.12 : 0.18);
      drawBowl(ctx, look, bowl, paint, contrastingColor(paint, [brights[mod(index + 2, brights.length)], pale, ink], 1.6), unit);
    }

    // ── Who rides where, and the line behind each of them
    const things: { y: number; draw: () => void }[] = [];
    const TALL = 0.23;
    const dress = (stream: Rand, floor: string): Rider => {
      const [a, b, c, d, e, f] = rolls(stream, 6);
      const skin = pick(skins, a);
      const shirt = contrastingColor(skin, [pick(withoutColor(brights, floor), b), pale, ink], 1.3);
      const pants = contrastingColor(shirt, [pick([...withoutColor(withoutColor(brights, shirt), floor), ink, pale], c), ink, pale], 1.4);
      return {
        skin,
        hair: pick(hairs, d),
        shirt,
        trim: contrastingColor(shirt, [pale, ink], 1.4),
        pants,
        shoe: contrastingColor(pants, [pick(brights, e), pale, ink], 1.4),
        hat: contrastingColor(skin, [pick(withoutColor(brights, shirt), f), ink, pale], 1.3),
        board: contrastingColor(floor, [pick(withoutColor(brights, floor), e), pale, ink], 1.4),
        kind: Math.floor(f * 60),
      };
    };
    const lineWidth = 0.014 + trails * 0.016;
    /** Three stripes: a dark edge, the colour, a light middle */
    const ribbon = (bowl: Bowl | undefined, steps: readonly Step[], color: string) => {
      for (const inside of bowl ? [true, false] : [false]) {
        ctx.save();
        if (inside && bowl) {
          ctx.beginPath();
          traceBowl(ctx, bowl, 1, 60);
          ctx.clip();
        }
        const keep = (is: boolean) => is === inside;
        drawTrail(ctx, steps, lineWidth + Math.max(0.007, 1.4 * thin), lerpColor(color, ink, 0.7), unit, keep);
        drawTrail(ctx, steps, lineWidth, color, unit, keep);
        if (lineWidth * unit > 5) drawTrail(ctx, steps, lineWidth * 0.3, lerpColor(color, pale, 0.7), unit, keep);
        ctx.restore();
      }
    };

    for (const { i, j, street, bowl, color, index } of spots) {
      if (street) continue;
      const stream = place(3, i, j);
      const [way, start, swing, chance1, chance2, chance3, airSide, sitA, sitB, sitter, poseRoll] = rolls(stream, 11);
      const others = withoutColor(brights, color);
      const turnWay = way < 0.5 ? 1 : -1;
      const middle = i === homeI && j === homeJ;
      const lineColor = (k: number) => contrastingColor(color, [others.length > 0 && !single ? others[mod(index + k, others.length)] : pale, pale, ink], 1.5);

      // One carves from wall to wall
      if (middle || chance1 < skaters) {
        const goal = start < 0.5 ? start * 1.7 - 0.3 : Math.PI + 0.3 - (start - 0.5) * 1.7;
        const steps = swingsOf(bowl, goal, turnWay, 1 + Math.round(trails * 3), 0.68 + swing * 0.26);
        ribbon(bowl, steps, lineColor(0));
        const [end, before] = [steps[steps.length - 1], steps[steps.length - 5]];
        const lean = -Math.cos(goal) * 0.42;
        const rider = dress(place(4, i, j, 0), color);
        const pose = [CARVE, LOW, CRUISE][Math.floor(poseRoll * 3)];
        things.push({
          y: end.y,
          draw: () => {
            shadow(end.x + 0.012, end.y + 0.008, 0.075, 0.022, lean);
            boxed(end.x, end.y, TALL, lean, end.x < before.x, (pen) => drawRider(pen, rider, pose));
          },
        });
      }

      // One flies out over the edge
      if (chance2 < skaters * 0.85) {
        const side = airSide < 0.5 ? -1 : 1;
        const a1 = -Math.PI / 2 + side * (0.75 + Math.abs(airSide - 0.5) * 1.1);
        const from = a1 + Math.PI - side * 0.6;
        const steps = through([mark(1.6, from + side * 0.7), mark(1.0, from + side * 0.25), mark(0.55, from - side * 0.35), mark(0.42, a1 + side * 0.95), mark(0.72, a1 + side * 0.16), mark(0.99, a1)], 14).map((point) => inBowl(bowl, point));
        ribbon(bowl, softened(steps).slice(Math.round(steps.length * (0.75 - trails * 0.75))), lineColor(1));
        const [ex, ey] = onBowl(bowl, 1, a1);
        const [ax, ay] = [ex + side * 0.035, ey - 0.13];
        const rider = dress(place(4, i, j, 1), color);
        const pose = poseRoll < 0.5 ? GRAB : FLY;
        const [sx, sy] = onBowl(bowl, 0.86, a1);
        things.push({
          y: ey,
          draw: () => {
            shadow(sx, sy, 0.07, 0.026, side * 0.5, 0.34);
            // The line goes on in the air as dashes
            ctx.strokeStyle = lineColor(1);
            ctx.lineWidth = Math.max(lineWidth * 0.5, 1.2 * thin);
            ctx.lineCap = 'round';
            ctx.setLineDash([0.004, 0.024]);
            ctx.beginPath();
            ctx.moveTo(ex, ey);
            ctx.quadraticCurveTo(ex + side * 0.02, ey - 0.06, ax, ay + 0.02);
            ctx.stroke();
            ctx.setLineDash([]);
            boxed(ax, ay, TALL * 1.05, side * 0.35, side < 0, (pen) => drawRider(pen, rider, pose));
          },
        });
      }

      // Friends sit on the far edge with their feet in the bowl
      const sitters = Math.floor(sitter * 2.5);
      for (let k = 0; k < sitters; k++) {
        if (chance3 > skaters + 0.1) break;
        const a = -Math.PI / 2 + (k === 0 ? -0.05 - sitA * 0.3 : 0.32 + sitB * 0.2);
        const [sx, sy] = onBowl(bowl, 1, a);
        const rider = dress(place(4, i, j, 2 + k), color);
        const pose = k === 0 && sitB < 0.5 ? CHEER : SIT;
        things.push({
          y: sy - 0.02,
          draw: () => {
            shadow(sx + 0.02, sy + 0.055, 0.045, 0.05, 0, 0.2);
            boxed(sx, sy, TALL * 0.92, 0, sitA < 0.5, (pen) => drawRider(pen, rider, pose));
          },
        });
      }
    }

    // ── Ramp, box or stairs between the bowls
    for (const { i, j, x, y, street, color, index } of spots) {
      if (!street) continue;
      const [mirrorRoll, chance, along, poseRoll] = rolls(place(5, i, j), 4);
      const mirror = mirrorRoll < 0.5;
      const flip = mirror ? -1 : 1;
      const others = withoutColor(brights, color);
      const second = contrastingColor(color, [others.length > 0 ? others[mod(index + 1, others.length)] : pale, pale, ink], 1.5);
      const kind = mod(Math.floor(firstPose * 3) + i + j * 2, 3);
      const size = [0.76, 0.74, 0.56][kind];
      const base = y + [0.17, 0.13, 0.15][kind];
      const rider = dress(place(4, i, j, 0), color);
      const rides = chance < skaters;
      const line = contrastingColor(concrete, [second, brights[mod(index + 2, brights.length)], ink, pale], 1.5);
      // A line that comes in from far left and leaves to the right
      const sweep = (marks: readonly Dot[]) => {
        const steps = through(marks, 16).map(([dx, dy]): Step => ({ x: x + dx * flip, y: base + dy, inside: false }));
        return steps.slice(Math.round(steps.length * (0.5 - trails * 0.5)));
      };
      things.push({
        y: base,
        draw: () => {
          ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.2);
          ctx.beginPath();
          ctx.moveTo(x - size * 0.48, base);
          ctx.lineTo(x + size * 0.5, base);
          ctx.lineTo(x + size * 0.5 + 0.07, base + 0.03);
          ctx.lineTo(x + size * 0.5 + 0.07, base - 0.16);
          ctx.lineTo(x + size * 0.48, base - 0.24);
          ctx.fill();
          boxed(x, base, size, 0, mirror, (pen) => [drawRamp, drawFunBox, drawStairs][kind](pen, color, kind === 0 ? wood : second));
          if (!rides) return;
          if (kind === 0) {
            // To and fro on the ramp, deeper into the picture each time
            const wave: Dot[] = [];
            const swings = 1 + Math.round(trails * 3);
            for (let k = 0; k <= swings * 24; k++) {
              const t = k / 24;
              const u = Math.cos(t * Math.PI + (swings % 2 ? 0 : Math.PI)) * 0.385;
              const depth = 0.29 - (t / swings) * 0.21;
              const over = Math.max(0, (Math.abs(u) - 0.16) / 0.25);
              const rise = 0.25 * (1 - Math.sqrt(Math.max(0, 1 - over * over))) + 0.03;
              wave.push([u * size, -(rise + depth) * size]);
            }
            const steps = softened(wave.map(([dx, dy]): Step => ({ x: x + dx * flip, y: base + dy, inside: false })));
            ribbon(undefined, steps, contrastingColor(color, [second, pale, ink], 1.5));
            const end = steps[steps.length - 1];
            shadow(end.x - flip * 0.02, end.y + 0.02, 0.06, 0.02, -flip * 0.6);
            boxed(end.x - flip * 0.005, end.y, TALL, flip * -0.55, !mirror, (pen) => drawRider(pen, rider, poseRoll < 0.5 ? CARVE : LOW));
          } else if (kind === 1) {
            const at = mix(-0.2, 0.2, along);
            ribbon(undefined, sweep([[-0.85, 0.1], [-0.6, -0.02], [-0.42, -0.1], [-0.3, -0.24], [-0.24, -0.3], [at * size, -0.42 * size - 0.004]]), line);
            boxed(x + at * size * flip, base - 0.425 * size, TALL, flip * -0.06, mirror, (pen) => drawRider(pen, rider, poseRoll < 0.5 ? FLY : CARVE));
          } else {
            // Jumps the steps
            const [jx, jy] = [0.13, -0.33 - along * 0.05];
            ribbon(undefined, sweep([[-0.7, -0.36], [-0.45, -0.42], [-0.2, -0.36], [-0.06, -0.35], [jx - 0.03, jy + 0.012]]), line);
            shadow(x + (jx + 0.03) * flip, base - 0.12, 0.075, 0.026, 0, 0.36);
            boxed(x + jx * flip, base + jy, TALL * 1.05, flip * 0.12, mirror, (pen) => drawRider(pen, rider, poseRoll < 0.5 ? GRAB : FLY));
          }
        },
      });
    }

    // ── Trees, cones, bags and music in the gaps
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const [dx, dy, kindRoll, tint, tint2, sizeRoll, pushChance, mirrorRoll] = rolls(place(6, i, j), 8);
        const x = (i + shiftX + mod(j, 2) * 0.5) * COL + (dx - 0.5) * 0.06;
        const y = (j + (shiftY - 0.5) * 0.8) * ROW + (dy - 0.5) * 0.12;
        if (!visible(x, y, 0.35)) continue;
        const color = pick(brights, tint);
        const second = contrastingColor(color, [pick(withoutColor(brights, color), tint2), pale, ink], 1.4);
        const kind = pick([0, 1, 2, 3, 0], kindRoll);
        const size = [0.27, 0.12, 0.14, 0.14][kind] * (0.9 + sizeRoll * 0.25);
        things.push({
          y,
          draw: () => {
            shadow(x + size * 0.18, y + size * 0.02, size * 0.42, size * 0.13);
            boxed(x, y, size, 0, false, (pen) => FILLERS[kind](pen, color, second, leaf));
          },
        });
        if (pushChance < skaters * 0.4 && kind !== 0) {
          const rider = dress(place(4, i, j, 7), concrete);
          const flip = mirrorRoll < 0.5;
          const py = y - 0.12;
          things.push({
            y: py,
            draw: () => {
              shadow(x + 0.015, py + 0.004, 0.075, 0.018);
              boxed(x, py, TALL, 0, flip, (pen) => drawRider(pen, rider, PUSH));
            },
          });
        }
      }
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
