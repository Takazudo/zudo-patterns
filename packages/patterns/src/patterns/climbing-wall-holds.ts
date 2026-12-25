import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'holdSize', label: 'Hold Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'panels', label: 'Panel Tilt', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Width of one route, in shares of the canvas's short side. */
const LANE = 0.42;
/** Climbing height between two climbers on a route */
const RISE = 0.84;
/** A climber's height */
const TALL = 0.53;
const PANEL_W = 0.5;
const PANEL_H = 0.43;
/** Where shadows fall */
const SUN: Dot = [0.55, 0.84];

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  brights: string[];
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

// ── Holds, about one unit wide around (0, 0) ────────────────────────────────

function outline(points: readonly Dot[]): (ctx: Ctx) => void {
  return (ctx) => traceBlob(ctx, points);
}

const JUG = outline([[-0.48, -0.06], [-0.34, -0.24], [0, -0.2], [0.34, -0.26], [0.49, -0.06], [0.36, 0.24], [0, 0.36], [-0.36, 0.25]]);
const PINCH = outline([[-0.2, -0.46], [0.2, -0.48], [0.25, -0.24], [0.13, 0.02], [0.27, 0.32], [0.16, 0.5], [-0.17, 0.48], [-0.27, 0.28], [-0.12, 0], [-0.27, -0.26]]);
const HORN = outline([[-0.44, 0.24], [-0.34, -0.06], [-0.06, -0.2], [0.2, -0.36], [0.38, -0.56], [0.5, -0.42], [0.42, -0.12], [0.16, 0.18], [-0.1, 0.38], [-0.32, 0.4]]);
const POCKET = outline([[-0.42, -0.2], [-0.12, -0.42], [0.28, -0.36], [0.47, -0.04], [0.32, 0.32], [-0.06, 0.42], [-0.4, 0.24]]);
const BEAN = outline([[-0.5, 0.1], [-0.42, -0.2], [-0.12, -0.28], [0.1, -0.12], [0.32, -0.26], [0.5, 0.02], [0.36, 0.28], [0, 0.32], [-0.34, 0.32]]);

function bolt(pen: Pen, x: number, y: number) {
  pen.ball(pen.look.metal, x, y, 0.075, 0.075, 0, 0.03);
  pen.disc(pen.look.ink, x, y, 0.032);
}

/** The back edge, turned to the ground, then the face */
function moulded(pen: Pen, color: string, trace: (ctx: Ctx) => void) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(0.035, 0.085);
  pen.form(deep(look, color, 0.42), trace, 0.06);
  ctx.restore();
  pen.form(color, trace, 0.045);
}

type Hold = (pen: Pen, color: string) => void;

const HOLDS: readonly Hold[] = [
  // Jug with a deep lip
  (pen, color) => {
    moulded(pen, color, JUG);
    pen.blob(deep(pen.look, color, 0.6), [[-0.34, -0.12], [0, -0.09], [0.35, -0.13], [0.24, 0.02], [0, 0.07], [-0.23, 0.03]], 0.001);
    pen.curve(light(pen.look, color, 0.6), 0.045, [-0.3, 0.12], [-0.16, 0.2], [0.02, 0.21], [0.16, 0.18]);
    bolt(pen, 0.24, 0.13);
  },
  // Edge for the finger tips
  (pen, color) => {
    const { look } = pen;
    moulded(pen, color, (ctx) => ctx.roundRect(-0.5, -0.17, 1, 0.34, [0.05, 0.05, 0.16, 0.16]));
    pen.flat(light(look, color, 0.5), -0.46, -0.145, 0.92, 0.09, 0.03);
    bolt(pen, 0, 0.055);
  },
  // Sloper
  (pen, color) => {
    const { look } = pen;
    moulded(pen, color, (ctx) => ctx.ellipse(0, 0, 0.5, 0.4, 0, 0, TAU));
    pen.disc(light(look, color, 0.22), -0.06, -0.06, 0.36, 0.26);
    pen.disc(light(look, color, 0.5), -0.15, -0.14, 0.17, 0.1, -0.3);
    bolt(pen, 0.1, 0.1);
  },
  (pen, color) => {
    moulded(pen, color, PINCH);
    pen.curve(light(pen.look, color, 0.5), 0.05, [-0.14, -0.36], [-0.16, -0.24], [-0.1, -0.14], [-0.05, -0.05]);
    bolt(pen, 0.02, 0.22);
  },
  (pen, color) => {
    moulded(pen, color, HORN);
    pen.curve(light(pen.look, color, 0.5), 0.05, [-0.2, 0.0], [0.0, -0.1], [0.2, -0.22], [0.38, -0.42]);
    bolt(pen, -0.18, 0.2);
  },
  (pen, color) => {
    const { look } = pen;
    moulded(pen, color, POCKET);
    for (const [x, y, r] of [[-0.14, -0.14, 0.13], [0.2, -0.08, 0.13]] as const) {
      pen.disc(light(look, color, 0.4), x, y + 0.02, r + 0.03, r + 0.02);
      pen.disc(deep(look, color, 0.72), x, y, r, r * 0.9);
    }
    bolt(pen, 0, 0.22);
  },
  // Ring
  (pen, color) => {
    const { look } = pen;
    moulded(pen, color, (ctx) => ctx.arc(0, 0, 0.44, 0, TAU));
    pen.ball(deep(look, color, 0.62), 0, 0, 0.18, 0.17, 0, 0.03);
    pen.arc(light(look, color, 0.5), 0.05, 0, 0, 0.32, Math.PI * 0.95, Math.PI * 1.6);
    bolt(pen, 0.21, 0.23);
  },
  (pen, color) => {
    moulded(pen, color, BEAN);
    pen.curve(light(pen.look, color, 0.55), 0.05, [-0.38, -0.04], [-0.32, -0.18], [-0.2, -0.2], [-0.08, -0.12]);
    bolt(pen, 0.14, 0.09);
  },
];

/** A big wooden box in the shape of a low pyramid, corners on the unit circle */
function drawVolume(pen: Pen, color: string, corners: number, turn: number, lean: number) {
  const { ctx, look } = pen;
  const rim = Array.from({ length: corners }, (_, i): Dot => {
    const a = turn + (i / corners) * TAU + Math.sin(i * 2.3 + lean * 9) * 0.22;
    return [Math.cos(a) * 0.5, Math.sin(a) * 0.5];
  });
  const tip: Dot = [(lean - 0.5) * 0.24, -0.1];
  pen.poly(deep(look, color, 0.3), rim, 0.024);
  for (let i = 0; i < corners; i++) {
    const [a, b] = [rim[i], rim[(i + 1) % corners]];
    const side = Math.atan2((a[1] + b[1]) / 2 - tip[1], (a[0] + b[0]) / 2 - tip[0]);
    const facing = -(Math.cos(side) * SUN[0] + Math.sin(side) * SUN[1]);
    pen.facet(facing > 0 ? light(look, color, facing * 0.34) : deep(look, color, -facing * 0.4), a, b, tip);
    // T-nut holes on the face
    ctx.fillStyle = withAlpha(look.ink, 0.6);
    ctx.beginPath();
    for (const [u, v] of [[0.32, 0.3], [0.3, 0.42], [0.5, 0.24]]) {
      const [x, y] = [tip[0] + (a[0] - tip[0]) * (1 - v) * (1 - u) + (b[0] - tip[0]) * (1 - v) * u, tip[1] + (a[1] - tip[1]) * (1 - v) * (1 - u) + (b[1] - tip[1]) * (1 - v) * u];
      ctx.moveTo(x + 0.016, y);
      ctx.arc(x, y, 0.016, 0, TAU);
    }
    ctx.fill();
  }
  for (const corner of rim) pen.line(withAlpha(look.ink, 0.35), 0.01, corner, tip);
}

// ── Climbers, seen from behind. Hips at (0, 0), about one unit tall. ────────

interface Pose {
  lean: number;
  /** Left and right */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  elbows?: readonly [number, number];
  knees?: readonly [number, number];
  /** Which hands and feet have a hold: left hand, right hand, left foot, right foot */
  holds: string;
  /** Where the head turns, -1 is left */
  gaze: number;
  chalk?: Dot;
}

const POSES: readonly Pose[] = [
  // Long reach over a high foot
  { lean: 0.16, hands: [[-0.22, -0.4], [0.25, -0.63]], feet: [[-0.2, 0.37], [0.25, 0.13]], holds: '1111', gaze: 1 },
  // Wide star
  { lean: -0.05, hands: [[-0.4, -0.44], [0.38, -0.46]], feet: [[-0.35, 0.27], [0.36, 0.25]], holds: '1111', gaze: -1 },
  // Heel hooked beside the hand
  { lean: -0.52, hands: [[-0.36, -0.42], [0.0, -0.53]], feet: [[-0.16, 0.36], [0.38, -0.12]], knees: [1, -1], holds: '1111', gaze: -1 },
  // Both feet have swung away
  { lean: -0.3, hands: [[-0.3, -0.56], [-0.02, -0.59]], feet: [[0.14, 0.35], [0.31, 0.27]], knees: [-1, -1], holds: '1100', gaze: 1 },
  // Rests on one straight arm, the other hand in the chalk bag
  { lean: 0.12, hands: [[0.09, 0.05], [0.2, -0.57]], feet: [[-0.2, 0.27], [0.21, 0.24]], elbows: [1, 1], holds: '0111', gaze: -1, chalk: [-0.2, 0.06] },
  // Leaps for a far hold
  { lean: 0.42, hands: [[-0.2, -0.05], [0.38, -0.58]], feet: [[-0.3, 0.22], [-0.05, 0.38]], knees: [1, 1], elbows: [-1, 1], holds: '0100', gaze: 1, chalk: [-0.3, -0.05] },
  // Knee dropped under a sideways pull
  { lean: 0.3, hands: [[-0.17, -0.47], [0.4, -0.38]], feet: [[-0.32, 0.3], [0.13, 0.33]], knees: [1, 1], holds: '1111', gaze: 1 },
];

const HAND_UP: Pose = { lean: 0.04, hands: [[-0.26, -0.5], [0.24, -0.52]], feet: [[-0.13, 0.4], [0.13, 0.4]], holds: '0000', gaze: 0 };
const BELAY: Pose = { lean: -0.06, hands: [[-0.2, -0.26], [0.17, -0.02]], feet: [[-0.12, 0.4], [0.12, 0.4]], elbows: [-1, 1], holds: '0000', gaze: 0 };

interface Climber {
  skin: string;
  hair: string;
  shirt: string;
  trim: string;
  pants: string;
  shoe: string;
  harness: string;
  bag: string;
  kind: number;
}

const TORSO = 0.25;

function bodyOf(pose: Pose) {
  const [cos, sin] = [Math.cos(pose.lean), Math.sin(pose.lean)];
  const at = (up: number, side: number): Dot => [up * sin + side * cos, -up * cos + side * sin];
  const arms = [-1, 1].map((side, i) => {
    const from = at(TORSO - 0.025, side * 0.088);
    return { from, ...joint(from, pose.hands[i], 0.165, 0.165, pose.elbows?.[i] ?? (pose.hands[i][1] < from[1] ? -side : side)) };
  });
  const legs = [-1, 1].map((side, i) => {
    const from = at(0.0, side * 0.048);
    return { from, ...joint(from, pose.feet[i], 0.215, 0.205, pose.knees?.[i] ?? -side) };
  });
  return { at, arms, legs, head: at(TORSO + 0.125, pose.gaze * 0.012) };
}

function traceClimber(ctx: Ctx, pose: Pose) {
  const { at, arms, legs, head } = bodyOf(pose);
  for (const { from, joint: elbow, end } of arms) {
    traceCapsule(ctx, from, 0.045, elbow, 0.038);
    traceCapsule(ctx, elbow, 0.038, end, 0.034);
  }
  for (const { from, joint: knee, end } of legs) {
    traceCapsule(ctx, from, 0.07, knee, 0.052);
    traceCapsule(ctx, knee, 0.052, end, 0.04);
  }
  traceCapsule(ctx, at(0, 0), 0.09, at(TORSO - 0.05, 0), 0.115);
  ctx.moveTo(head[0] + 0.1, head[1]);
  ctx.arc(...head, 0.1, 0, TAU);
}

function drawClimber(pen: Pen, who: Climber, pose: Pose) {
  const { ctx, look } = pen;
  const { at, arms, legs, head } = bodyOf(pose);
  const rim = 0.02;
  const bone = (color: string, a: Dot, ra: number, b: Dot, rb: number) => pen.form(color, (c) => traceCapsule(c, a, ra, b, rb), rim);
  const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
  const shorts = who.kind % 3 === 1;
  const sleeves = who.kind % 4;

  // Legs
  for (const [i, { from, joint: knee, end }] of legs.entries()) {
    const side = i ? 1 : -1;
    const ankle = between(knee, end, 0.9);
    bone(shorts ? who.skin : who.pants, knee, 0.05, ankle, 0.034);
    const toes = Math.atan2(end[1] - knee[1], end[0] - knee[0]);
    const point = pose.holds[2 + i] === '1' ? mix(toes, side > 0 ? 0.2 : Math.PI - 0.2, 0.5) : toes + side * 0.35;
    const tip: Dot = [end[0] + Math.cos(point) * 0.055, end[1] + Math.sin(point) * 0.055];
    bone(who.shoe, end, 0.042, tip, 0.027);
    pen.line(contrastingColor(who.shoe, [look.pale, look.ink], 1.4), 0.016, between(end, tip, -0.2), between(end, tip, 0.8));
    bone(who.pants, from, 0.07, knee, 0.052);
    if (!shorts) {
      ctx.fillStyle = who.pants;
      ctx.beginPath();
      traceCapsule(ctx, between(knee, from, 0.25), 0.05, between(knee, ankle, 0.3), 0.042);
      ctx.fill();
    } else {
      const hem = between(knee, from, 0.12);
      const across = Math.atan2(knee[1] - from[1], knee[0] - from[0]) + Math.PI / 2;
      pen.line(who.trim, 0.018, [hem[0] + Math.cos(across) * 0.045, hem[1] + Math.sin(across) * 0.045], [hem[0] - Math.cos(across) * 0.045, hem[1] - Math.sin(across) * 0.045]);
    }
    // Leg loop of the harness
    const loop = between(from, knee, 0.36);
    const way = Math.atan2(knee[1] - from[1], knee[0] - from[0]) + Math.PI / 2;
    pen.line(who.harness, 0.026, [loop[0] + Math.cos(way) * 0.056, loop[1] + Math.sin(way) * 0.056], [loop[0] - Math.cos(way) * 0.056, loop[1] - Math.sin(way) * 0.056]);
  }

  // Arms, on the wall side of the body
  const drawArm = (i: number) => {
    const { from, joint: elbow, end } = arms[i];
    bone(who.skin, elbow, 0.036, between(elbow, end, 0.88), 0.026);
    if (sleeves === 0) {
      bone(who.skin, from, 0.043, elbow, 0.036);
    } else {
      bone(who.shirt, from, 0.05, sleeves === 1 ? elbow : between(from, elbow, 0.62), sleeves === 1 ? 0.04 : 0.046);
      if (sleeves !== 1) {
        ctx.fillStyle = who.skin;
        ctx.beginPath();
        traceCapsule(ctx, between(from, elbow, 0.86), 0.034, between(elbow, end, 0.3), 0.033);
        ctx.fill();
      } else {
        ctx.fillStyle = who.shirt;
        ctx.beginPath();
        traceCapsule(ctx, between(elbow, from, 0.2), 0.036, between(elbow, end, 0.45), 0.032);
        ctx.fill();
      }
    }
    if (sleeves === 2) {
      ctx.fillStyle = who.skin;
      ctx.beginPath();
      traceCapsule(ctx, between(from, elbow, 0.86), 0.034, between(elbow, end, 0.3), 0.033);
      ctx.fill();
    }
    pen.ball(who.skin, ...end, 0.04, 0.036, 0, rim);
    if (pen.pixel > 150) {
      const reach = Math.atan2(end[1] - elbow[1], end[0] - elbow[0]);
      for (const k of [-1, 0, 1]) {
        const spread = reach + k * 0.5;
        pen.line(deep(look, who.skin, 0.55), 0.007, [end[0] + Math.cos(spread) * 0.014, end[1] + Math.sin(spread) * 0.014], [end[0] + Math.cos(spread) * 0.034, end[1] + Math.sin(spread) * 0.034]);
      }
    }
  };
  const chalking = pose.holds === '0111' ? 0 : -1;
  for (const i of [0, 1]) if (i !== chalking) drawArm(i);

  // Hips, back and shoulders
  pen.form(who.pants, (c) => traceCapsule(c, at(0.015, -0.035), 0.068, at(0.015, 0.035), 0.068), rim);
  const [neckL, neckR, l1, r1, l2, r2] = [at(TORSO + 0.015, -0.05), at(TORSO + 0.015, 0.05), at(TORSO - 0.03, -0.128), at(TORSO - 0.03, 0.128), at(0.03, -0.088), at(0.03, 0.088)];
  const shirt = (c: Ctx) => {
    c.moveTo(...neckL);
    c.quadraticCurveTo(...at(TORSO + 0.012, -0.122), ...l1);
    c.quadraticCurveTo(...at(0.1, -0.098), ...l2);
    c.quadraticCurveTo(...at(0.005, 0), ...r2);
    c.quadraticCurveTo(...at(0.1, 0.098), ...r1);
    c.quadraticCurveTo(...at(TORSO + 0.012, 0.122), ...neckR);
    c.closePath();
  };
  bone(who.skin, at(TORSO - 0.02, 0), 0.04, at(TORSO + 0.06, 0), 0.036);
  pen.form(who.shirt, shirt, rim);
  ctx.save();
  ctx.beginPath();
  shirt(ctx);
  ctx.clip();
  if (sleeves === 0) {
    // Racer back
    for (const side of [-1, 1]) pen.blob(who.skin, [at(TORSO + 0.06, side * 0.11), at(TORSO - 0.0, side * 0.045), at(0.13, side * 0.055), at(0.12, side * 0.12), at(0.18, side * 0.18)], 0.012);
  } else if (who.kind % 5 === 1) {
    for (const up of [0.06, 0.12, 0.18]) pen.line(who.trim, 0.024, at(up, -0.14), at(up - 0.014, 0), at(up, 0.14));
  } else if (who.kind % 5 === 2) {
    pen.disc(who.trim, ...at(0.135, 0), 0.052);
    pen.facet(who.shirt, at(0.105, -0.035), at(0.17, 0), at(0.105, 0.035));
  } else {
    pen.line(who.trim, 0.05, at(TORSO, 0.13), at(0.02, -0.1));
  }
  pen.facet(withAlpha(look.ink, 0.13), at(TORSO, 0.07), at(TORSO, 0.2), at(-0.02, 0.2), at(-0.02, 0.045));
  ctx.restore();
  // Harness and chalk bag
  pen.line(deep(look, who.harness, 0.6), 0.05, at(0.028, -0.09), at(0.012, 0), at(0.028, 0.09));
  pen.line(who.harness, 0.03, at(0.028, -0.088), at(0.012, 0), at(0.028, 0.088));
  const hang = at(0.0, chalking === 0 ? 0.06 : -0.012);
  pen.box(who.bag, hang[0] - 0.044, hang[1] + 0.008, 0.088, 0.092, [0.016, 0.016, 0.036, 0.036], rim * 0.8);
  pen.ball(look.pale, hang[0], hang[1] + 0.012, 0.05, 0.02, 0, rim * 0.7);
  if (chalking === 0) drawArm(0);

  // Head from behind, turned a little to the next hold
  const [hx, hy] = head;
  const g = pose.gaze;
  const tilt = pose.lean * 0.5 - (g === 0 ? 0 : g * 0.12);
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(tilt);
  pen.ball(who.skin, 0, 0, 0.088, 0.094, 0, rim);
  if (g !== 0) {
    pen.ball(who.skin, g * 0.09, 0.012, 0.018, 0.015, 0, rim * 0.7);
    pen.disc(who.skin, g * 0.07, 0.012, 0.026, 0.024);
    pen.disc(look.ink, g * 0.066, -0.012, 0.0085, 0.013);
    pen.line(deep(look, who.skin, 0.6), 0.008, [g * 0.072, 0.048], [g * 0.056, 0.05]);
  }
  const back = -g * 0.02;
  const style = who.kind % 6;
  const cap = (c: Ctx, low: number) => {
    c.moveTo(-0.094 + back * (g > 0 ? 1 : -0.2), low);
    c.bezierCurveTo(-0.115, -0.06, -0.07, -0.112, 0, -0.112);
    c.bezierCurveTo(0.07, -0.112, 0.115, -0.06, 0.094 + back * (g < 0 ? 1 : -0.2), low);
    c.quadraticCurveTo(back * 2, low + 0.05, -0.094 + back * (g > 0 ? 1 : -0.2), low);
  };
  const hairShape = (c: Ctx) => {
    if (g === 0) cap(c, 0.04);
    else {
      c.moveTo(g * 0.05, -0.1);
      c.bezierCurveTo(-g * 0.05, -0.125, -g * 0.115, -0.07, -g * 0.104, 0.02);
      c.quadraticCurveTo(-g * 0.09, 0.085, -g * 0.03, 0.088);
      c.quadraticCurveTo(g * 0.02, 0.05, g * 0.02, 0.01);
      c.quadraticCurveTo(g * 0.03, -0.04, g * 0.082, -0.05);
      c.quadraticCurveTo(g * 0.08, -0.085, g * 0.05, -0.1);
    }
  };
  if (style === 4) {
    // Curls
    ctx.beginPath();
    for (let k = 0; k < 9; k++) {
      const a = Math.PI * (0.95 + k * 0.14) - g * 0.5;
      const [x, y] = [Math.cos(a) * 0.085 - g * 0.014, Math.sin(a) * 0.085 - 0.012];
      ctx.moveTo(x + 0.045, y);
      ctx.arc(x, y, 0.045, 0, TAU);
    }
    ctx.lineWidth = rim;
    ctx.strokeStyle = deep(look, who.hair, 0.74);
    ctx.stroke();
    ctx.fillStyle = who.hair;
    ctx.fill();
  }
  pen.form(who.hair, hairShape, style === 4 ? 0.001 : rim);
  if (g !== 0) pen.ball(who.skin, g * 0.018, 0.022, 0.018, 0.024, 0, rim * 0.6);
  if (style === 0) {
    // Bun
    pen.ball(who.hair, -g * 0.055, -0.115, 0.045, 0.042, 0, rim);
    pen.line(who.trim, 0.016, [-g * 0.055 - 0.028, -0.082], [-g * 0.055 + 0.028, -0.084]);
  } else if (style === 2 || style === 5) {
    // Helmet
    pen.form(who.bag, (c) => {
      c.moveTo(-0.11, -0.02);
      c.bezierCurveTo(-0.125, -0.15, 0.125, -0.15, 0.11, -0.02);
      c.quadraticCurveTo(0, 0.008, -0.11, -0.02);
    }, rim);
    for (const x of [-0.045, 0, 0.045]) pen.line(deep(look, who.bag, 0.5), 0.014, [x * 0.9, -0.095], [x * 1.15, -0.045]);
  } else if (style === 3) {
    // Headband
    pen.line(who.trim, 0.03, [-0.092, -0.045], [0, -0.03], [0.09, -0.045]);
  }
  ctx.rotate(-tilt);
  if (style === 1) {
    // The pony tail hangs straight down
    const x = -g * 0.075;
    pen.form(who.hair, (c) => {
      c.moveTo(x - 0.02, -0.05);
      c.bezierCurveTo(x - 0.07, 0.03, x - 0.05, 0.12, x - 0.005, 0.19);
      c.bezierCurveTo(x + 0.045, 0.12, x + 0.05, 0.03, x + 0.022, -0.05);
      c.closePath();
    }, rim);
    pen.line(who.trim, 0.024, [x - 0.02, -0.045], [x + 0.022, -0.045]);
  }
  ctx.restore();
}

function puff(ctx: Ctx, color: string, x: number, y: number, size: number, turn: number) {
  for (const [far, alpha] of [[1, 0.35], [0.62, 0.5]] as const) {
    ctx.fillStyle = withAlpha(color, alpha);
    ctx.beginPath();
    for (let k = 0; k < 7; k++) {
      const a = turn + (k / 7) * TAU;
      const r = size * (0.3 + 0.16 * Math.abs(Math.sin(k * 2.1 + turn * 3)));
      const [cx, cy] = [x + Math.cos(a) * size * 0.46 * far, y + Math.sin(a) * size * 0.34 * far];
      ctx.moveTo(cx + r * far, cy);
      ctx.arc(cx, cy, r * far, 0, TAU);
    }
    ctx.fill();
  }
}

interface Grip {
  x: number;
  y: number;
  size: number;
  kind: number;
  turn: number;
  color: string;
  used: boolean;
}

// scheme-mode: overlay — climbers, bright holds and soft mats lie over a wall in tones of the background colour
export const climbingWallHolds: PatternGenerator = {
  name: 'climbing-wall-holds',
  displayName: 'Climbing Wall Holds',
  description:
    'Climbers stretch, swing and leap up a gym wall of tilted panels with bolt holes, each route set in one colour of jugs, edges, horns and pockets, with wooden volumes, ropes, chalk clouds and crash mats below. Bouldering, sport climbing, gym.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const holdSize = getParam(options, paramDefs, 'holdSize');
    const climbers = getParam(options, paramDefs, 'climbers');
    const tilt = getParam(options, paramDefs, 'panels');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single
      ? [0.05, 0.6, 0.3].map((by) => lerpColor(ink, pale, night ? 1 - by * 0.8 : by))
      : strong.length < 3
        ? [...strong, lerpColor(strong[0], pale, 0.55), lerpColor(strong[0], ink, 0.45)]
        : strong;
    const warm = hasWarmth(fgColors) && !single;
    const look: Look = { bg, ink, pale, metal: lerpColor(ink, pale, 0.72), brights };
    const skins = warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : [0.9, 0.66, 0.78].map((by) => lerpColor(ink, pale, by));
    const hairs = warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : [0.08, 0.3, 0.02].map((by) => lerpColor(ink, pale, by));
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstColour, colourStep, firstPose, firstPaint, poseStep, spot] = rolls(place(0), 8);
    const turnOf = (index: number) => brights[mod(index, brights.length)];

    const { width: W, height: H } = enterVisibleFrame(ctx, options);
    const unit = Math.min(W, H) / granularity;
    const [halfX, halfY] = [W / 2 / unit, H / 2 / unit];
    const [outX, outY] = [options.width / 2 / unit, options.height / 2 / unit];
    ctx.translate(W / 2, H / 2);
    ctx.scale(unit, unit);
    const thin = 1 / unit;
    const visible = (x: number, y: number, r: number) => Math.abs(x) < outX + r && Math.abs(y) < outY + r;
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(mirror ? -size : size, size);
      ctx.rotate(turn);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };
    /** Upper edge of the crash mats */
    const floor = halfY - 0.105;

    // ── Panels: every corner stands out from the wall by its own amount
    const wall = lerpColor(bg, night ? pale : ink, night ? 0.1 : 0.12);
    const corner = (i: number, j: number) => {
      const [a, b, z] = rolls(place(1, i, j), 3);
      return { x: (i + (a - 0.5) * 0.62 + (shiftX - 0.5)) * PANEL_W + mod(j, 2) * PANEL_W * 0.35, y: (j + (b - 0.5) * 0.56 + shiftY) * PANEL_H, z: (z - 0.5) * tilt };
    };
    type Corner = ReturnType<typeof corner>;
    const toneOf = (a: Corner, b: Corner, c: Corner) => {
      const [ux, uy, uz, vx, vy, vz] = [b.x - a.x, b.y - a.y, b.z - a.z, c.x - a.x, c.y - a.y, c.z - a.z];
      const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      return (nx * 0.5 + ny * 0.86) / (Math.hypot(nx, ny, nz) || 1);
    };
    const [colsP, rowsP] = [Math.ceil(outX / PANEL_W) + 2, Math.ceil(outY / PANEL_H) + 2];
    const nuts = Math.max(0.0052, 0.7 / unit);
    for (let j = -rowsP; j <= rowsP; j++) {
      for (let i = -colsP; i <= colsP; i++) {
        const quad = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
        const [cx, cy] = [(quad[0].x + quad[2].x) / 2, (quad[0].y + quad[2].y) / 2];
        const [cut, paint, tint] = rolls(place(2, i, j), 3);
        if (!visible(cx, cy, PANEL_W)) continue;
        const base = paint < 0.24 ? lerpColor(wall, turnOf(Math.floor(tint * 13)), single ? 0.2 : 0.42) : wall;
        const halves = cut < 0.5 ? [[0, 1, 2], [0, 2, 3]] : [[0, 1, 3], [1, 2, 3]];
        for (const half of halves) {
          const [a, b, c] = half.map((k) => quad[k]);
          const tone = toneOf(a, b, c);
          const color = tone < 0 ? lerpColor(base, pale, Math.min(0.5, -tone * (night ? 0.42 : 0.8))) : lerpColor(base, ink, Math.min(0.55, tone * (night ? 0.95 : 0.55)));
          ctx.fillStyle = color;
          ctx.strokeStyle = color;
          ctx.lineWidth = thin;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineTo(c.x, c.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.strokeStyle = withAlpha(ink, night ? 0.5 : 0.3);
        ctx.lineWidth = Math.max(0.0045, thin);
        ctx.beginPath();
        ctx.moveTo(quad[1].x, quad[1].y);
        ctx.lineTo(quad[0].x, quad[0].y);
        ctx.lineTo(quad[3].x, quad[3].y);
        ctx.stroke();
        // Bolt holes follow the panel's own slant
        ctx.fillStyle = withAlpha(ink, night ? 0.62 : 0.42);
        ctx.beginPath();
        for (let v = 0.09; v < 1; v += 0.164) {
          for (let u = 0.08; u < 1; u += 0.14) {
            const x = mix(mix(quad[0].x, quad[1].x, u), mix(quad[3].x, quad[2].x, u), v);
            const y = mix(mix(quad[0].y, quad[1].y, u), mix(quad[3].y, quad[2].y, u), v);
            ctx.moveTo(x + nuts, y);
            ctx.arc(x, y, nuts, 0, TAU);
          }
        }
        ctx.fill();
      }
    }

    // ── Who climbs where
    const lanes = Math.ceil(outX / LANE) + 2;
    const stories = Math.ceil((outY + halfY) / RISE) + 2;
    const laneX = (lane: number) => (lane + (shiftX - 0.5) * 0.9) * LANE;
    const spotOf = (lane: number, story: number) => {
      const [dx, dy, chance, mirror, a, b, c, d, e, f] = rolls(place(3, lane, story), 10);
      return {
        x: laneX(lane) + (dx - 0.5) * 0.06,
        y: floor - 0.33 - (story + mod(lane, 2) * 0.34) * RISE + (dy - 0.5) * 0.05,
        chance,
        mirror: mirror < 0.5,
        looks: [a, b, c, d, e, f],
      };
    };
    // One climber always hangs near the middle.
    let star = [0, 0];
    let starGap = Infinity;
    for (let lane = -lanes; lane <= lanes; lane++) {
      for (let story = 0; story < stories; story++) {
        const { x, y } = spotOf(lane, story);
        const gap = Math.hypot(x - (spot - 0.5) * halfX * 0.5, y + 0.03);
        if (gap < starGap) [star, starGap] = [[lane, story], gap];
      }
    }
    const dress = (looks: readonly number[], route: string): Climber => {
      const skin = pick(skins, looks[0]);
      const shirt = contrastingColor(skin, [pick(withoutColor(brights, route), looks[1]), pick(brights, looks[2]), ink], 1.3);
      const pants = contrastingColor(shirt, [pick([...withoutColor(brights, shirt), lerpColor(ink, bg, night ? 0.5 : 0.12)], looks[3]), ink, pale], 1.35);
      return {
        skin,
        hair: pick(hairs, looks[4]),
        shirt,
        trim: contrastingColor(shirt, [pale, ink], 1.4),
        pants,
        shoe: contrastingColor(pants, [pick(brights, looks[5]), pale, ink], 1.4),
        harness: contrastingColor(pants, [ink, pale], 1.8),
        bag: contrastingColor(pants, [pick(withoutColor(brights, pants), looks[2]), pale], 1.3),
        kind: Math.floor(looks[5] * 60),
      };
    };

    // ── Routes: holds wind from the mats to the top, through the hands and feet of the climbers
    interface Someone {
      x: number;
      y: number;
      mirror: boolean;
      pose: Pose;
      who: Climber;
      lane: number;
    }
    const crowd: Someone[] = [];
    const grips: Grip[] = [];
    const topOf = new Map<number, Someone>();
    for (let lane = -lanes; lane <= lanes; lane++) {
      const route = turnOf(Math.floor(firstColour * 11) + lane * (1 + Math.floor(colourStep * Math.max(1, brights.length - 1))));
      const line: Dot[] = [[laneX(lane), floor - 0.06]];
      for (let story = 0; story < stories; story++) {
        const { x, y, chance, mirror, looks } = spotOf(lane, story);
        const here = lane === star[0] && story === star[1];
        if (!here && chance > climbers) continue;
        const pose = POSES[mod(Math.floor(firstPose * 7) + lane * (2 + Math.floor(poseStep * 3)) + story * 3, POSES.length)];
        const flip = mirror ? -1 : 1;
        const spots = [...pose.hands, ...pose.feet];
        for (const [k, [px, py]] of spots.entries()) {
          const [kind, turn, size] = rolls(place(4, lane, story, k), 3);
          if (pose.holds[k] !== '1') continue;
          grips.push({
            x: x + px * TALL * flip,
            y: y + py * TALL + (k < 2 ? 0.006 : 0.02),
            size: (k < 2 ? 0.125 : 0.085) * (0.9 + size * 0.25),
            kind: Math.floor(kind * HOLDS.length),
            turn: (turn - 0.5) * 0.5,
            color: route,
            used: true,
          });
        }
        // The leap ends at a hold just out of reach.
        if (pose.holds === '0100') grips.push({ x: x - 0.14 * TALL * flip, y: y - 0.12 * TALL, size: 0.12, kind: 0, turn: 0, color: route, used: true });
        line.push([x, y + 0.4 * TALL], [x, y - 0.62 * TALL]);
        const someone = { x, y, mirror, pose, who: dress(looks, route), lane };
        crowd.push(someone);
        if (y > -halfY + 0.1) topOf.set(lane, someone);
      }
      line.push([laneX(lane), -outY - 0.3]);
      for (let k = 0; k + 1 < line.length; k += 2) {
        const [[ax, ay], [bx, by]] = [line[k], line[k + 1]];
        const steps = Math.round((ay - by) / 0.115);
        for (let n = 0; n < steps; n++) {
          const [a, b, c, kind, turn] = rolls(place(5, lane, k, n), 5);
          const t = (n + 0.5) / steps;
          grips.push({
            x: mix(ax, bx, t) + (n % 2 ? 1 : -1) * (0.05 + a * 0.05),
            y: mix(ay, by, t) + (b - 0.5) * 0.03,
            size: 0.07 + c * c * 0.085,
            kind: Math.floor(kind * HOLDS.length),
            turn: (turn - 0.5) * 1.2,
            color: route,
            used: false,
          });
        }
      }
    }

    // ── Wooden volumes between the routes
    for (let lane = -lanes; lane <= lanes; lane++) {
      for (let k = 0; k < Math.ceil((outY + halfY) / 0.62) + 1; k++) {
        const [dx, dy, size, turn, paint, chance, lean] = rolls(place(6, lane, k), 7);
        const [x, y] = [laneX(lane) + LANE / 2 + (dx - 0.5) * 0.12, floor - 0.2 - (k + dy * 0.6) * 0.62];
        const r = 0.15 + size * 0.13;
        if (chance > 0.62 || !visible(x, y, r)) continue;
        const corners = 3 + Math.floor(turn * 3.99) % 4;
        const color = paint < 0.45 ? lerpColor(wall, warm ? '#c79255' : pale, night ? 0.55 : 0.7) : lerpColor(wall, turnOf(Math.floor(paint * 17)), 0.72);
        ctx.fillStyle = withAlpha(ink, night ? 0.42 : 0.24);
        ctx.beginPath();
        ctx.ellipse(x + SUN[0] * 0.03, y + SUN[1] * 0.04, r * 0.5, r * 0.47, 0, 0, TAU);
        ctx.fill();
        boxed(x, y, r, 0, false, (pen) => drawVolume(pen, color, corners, turn * TAU, lean));
      }
    }

    // ── Holds
    const seen = grips.filter(({ x, y, size }) => visible(x, y, size * 1.6) && y < floor);
    ctx.fillStyle = withAlpha(ink, night ? 0.45 : 0.28);
    ctx.beginPath();
    for (const { x, y, size, kind } of seen) {
      const r = size * holdSize;
      const [rx, ry] = kind === 1 ? [0.52, 0.24] : kind === 3 ? [0.3, 0.52] : [0.5, 0.42];
      const [sx, sy] = [x + SUN[0] * r * 0.24, y + SUN[1] * r * 0.3];
      ctx.moveTo(sx + r * rx, sy);
      ctx.ellipse(sx, sy, r * rx, r * ry, 0, 0, TAU);
    }
    ctx.fill();
    for (const { x, y, size, kind, turn, color, used } of seen) {
      boxed(x, y, size * holdSize, turn, false, (pen) => {
        HOLDS[kind](pen, color);
        if (used) {
          pen.disc(withAlpha(pale, 0.5), -0.1, -0.12, 0.22, 0.08, 0.2);
          pen.disc(withAlpha(pale, 0.5), 0.2, -0.02, 0.1, 0.05, -0.4);
        }
      });
    }

    // ── Ropes run over a ring at the top and down to a partner on the mats.
    const rope = (color: string, a: Dot, bend: Dot, b: Dot) => {
      const width = Math.max(0.0085, 1.2 / unit);
      const trace = (dx: number, dy: number) => {
        ctx.beginPath();
        ctx.moveTo(a[0] + dx, a[1] + dy);
        ctx.quadraticCurveTo(bend[0] + dx, bend[1] + dy, b[0] + dx, b[1] + dy);
      };
      ctx.lineCap = 'round';
      ctx.strokeStyle = withAlpha(ink, night ? 0.4 : 0.2);
      ctx.lineWidth = width * 1.2;
      trace(0.014, 0.02);
      ctx.stroke();
      ctx.strokeStyle = lerpColor(color, ink, 0.7);
      ctx.lineWidth = width * 1.75;
      trace(0, 0);
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
      if (width * unit > 2) {
        ctx.setLineDash([0.012, 0.016]);
        ctx.lineCap = 'butt';
        ctx.strokeStyle = contrastingColor(color, [pale, ink], 1.5);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    };
    const ends: [string, Dot, Dot, Dot][] = [];
    const partners: { x: number; pose: Pose; looks: readonly number[]; mirror: boolean; lane: number }[] = [];
    for (let lane = -lanes; lane <= lanes; lane++) {
      const [roll, side, tint, ...looks] = rolls(place(7, lane), 9);
      const someone = topOf.get(lane);
      const belays = mod(lane, 2) === 1 && someone && roll < 0.8;
      const x = laneX(lane) + (belays ? (side < 0.5 ? -0.08 : 0.08) : 0);
      if (belays) {
        const color = contrastingColor(wall, [turnOf(Math.floor(tint * 11)), pale, ink], 1.5);
        const ring: Dot = [laneX(lane) + 0.02, -halfY + 0.05];
        rope(color, [someone.x, someone.y], [someone.x + 0.01, mix(someone.y, ring[1], 0.5)], ring);
        const lower: [string, Dot, Dot, Dot] = [color, [ring[0] + 0.012, ring[1]], [mix(ring[0], x, 0.62), mix(ring[1], floor, 0.62)], [x + (side < 0.5 ? -0.11 : 0.11), halfY - 0.12]];
        rope(...lower);
        ends.push(lower);
        boxed(...ring, 0.07, 0, false, (pen) => {
          pen.box(look.metal, -0.28, -0.62, 0.56, 0.34, 0.08, 0.08);
          pen.disc(ink, 0, -0.45, 0.07);
          pen.arc(deep(look, look.metal, 0.75), 0.24, 0, 0, 0.26, 0, TAU);
          pen.arc(look.metal, 0.11, 0, 0, 0.26, 0, TAU);
        });
        partners.push({ x, pose: BELAY, looks, mirror: side >= 0.5, lane });
      } else if (roll < 0.42) {
        partners.push({ x, pose: HAND_UP, looks, mirror: side < 0.5, lane });
      }
    }

    // ── Climbers
    for (const { x, y, mirror, pose } of crowd) {
      if (!visible(x, y, TALL)) continue;
      boxed(x + SUN[0] * 0.05, y + SUN[1] * 0.05, TALL, 0, mirror, ({ ctx: c }) => {
        c.fillStyle = withAlpha(ink, night ? 0.4 : 0.24);
        c.beginPath();
        traceClimber(c, pose);
        c.fill();
      });
    }
    for (const { x, y, mirror, pose, who } of crowd) {
      if (!visible(x, y, TALL)) continue;
      boxed(x, y, TALL, 0, mirror, (pen) => {
        drawClimber(pen, who, pose);
        if (pose.chalk) puff(ctx, pale, ...pose.chalk, 0.17, x * 9);
      });
    }

    // ── Crash mats with a seam and a side face
    const mat = 0.62;
    ctx.fillStyle = withAlpha(ink, night ? 0.5 : 0.28);
    ctx.fillRect(-outX, floor - 0.02, outX * 2, 0.03);
    for (let i = -Math.ceil(outX / mat) - 1; i <= Math.ceil(outX / mat); i++) {
      const x = (i + firstPaint) * mat;
      const color = lerpColor(turnOf(i + Math.floor(firstPaint * 9)), bg, 0.12);
      ctx.fillStyle = lerpColor(color, pale, 0.16);
      ctx.fillRect(x, floor, mat + thin, 0.05);
      ctx.fillStyle = lerpColor(color, ink, 0.22);
      ctx.fillRect(x, floor + 0.045, mat + thin, outY + halfY);
      ctx.fillStyle = lerpColor(color, pale, 0.5);
      ctx.fillRect(x, floor + 0.045, mat, 0.006);
      ctx.fillStyle = lerpColor(color, ink, 0.55);
      ctx.fillRect(x, floor, 0.007, outY + halfY);
      ctx.fillRect(x, floor - 0.002, mat, 0.005);
    }

    // The rope hangs in front of the mats too.
    ctx.save();
    ctx.beginPath();
    ctx.rect(-outX, floor, outX * 2, outY + halfY);
    ctx.clip();
    for (const lower of ends) rope(...lower);
    ctx.restore();

    // ── Partners in front, cut off by the lower edge
    for (const { x, pose, looks, mirror, lane } of partners) {
      if (!visible(x, halfY, 0.4)) continue;
      const who = dress(looks, turnOf(lane));
      boxed(x, halfY + 0.02, 0.56, 0, mirror, (pen) => drawClimber(pen, who, pose));
    }
    ctx.restore();
  },
};
