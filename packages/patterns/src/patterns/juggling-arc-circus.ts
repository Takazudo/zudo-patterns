import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'actSize', label: 'Act Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'props', label: 'Things in the Air', min: 3, max: 9, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'arcs', label: 'Arc Height', min: 0.6, max: 1.3, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Room for one act and height from one ring to the next, in shares of the canvas's short side. */
const COL = 0.46;
const ROW = 0.8;
/** Height of a performer, and of the stool in performer heights */
const TALL = 0.35;
const STOOL = 0.3;
const CURB = 0.085;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  gold: string;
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

const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const RIM = 0.024;

// ── Things to throw, about one unit long around (0, 0) ──────────────────────

type Prop = (pen: Pen, color: string, second: string, turn: number) => void;

const ball: Prop = (pen, color, second, turn) => {
  const { ctx, look } = pen;
  pen.ball(color, 0, 0, 0.42, 0.42, 0, 0.09);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.41, 0, TAU);
  ctx.clip();
  ctx.rotate(turn);
  pen.disc(second, 0, 0, 0.6, 0.13);
  ctx.restore();
  pen.disc(light(look, color, 0.7), -0.15, -0.17, 0.09, 0.07, -0.6);
};

const club: Prop = (pen, color, second, turn) => {
  const { ctx, look } = pen;
  ctx.save();
  ctx.rotate(turn);
  pen.form(color, (c) => {
    c.moveTo(-0.035, 0.5);
    c.lineTo(-0.045, 0.1);
    c.bezierCurveTo(-0.17, -0.12, -0.17, -0.42, -0.06, -0.62);
    c.quadraticCurveTo(0, -0.68, 0.06, -0.62);
    c.bezierCurveTo(0.17, -0.42, 0.17, -0.12, 0.045, 0.1);
    c.lineTo(0.035, 0.5);
    c.closePath();
  }, 0.09);
  pen.facet(second, [-0.125, -0.12], [0.125, -0.12], [0.145, -0.3], [-0.145, -0.3]);
  pen.line(look.pale, 0.07, [0, 0.14], [0, 0.48]);
  pen.ball(second, 0, 0.53, 0.065, 0.055, 0, 0.06);
  ctx.restore();
};

const torch: Prop = (pen, color, second, turn) => {
  const { ctx, look } = pen;
  ctx.save();
  ctx.rotate(turn);
  pen.form(look.gold, (c) => {
    c.moveTo(-0.15, -0.2);
    c.bezierCurveTo(-0.3, -0.5, -0.02, -0.6, 0.0, -0.95);
    c.bezierCurveTo(0.12, -0.72, 0.3, -0.5, 0.15, -0.2);
    c.closePath();
  }, 0.08);
  pen.form(look.pale, (c) => {
    c.moveTo(-0.07, -0.2);
    c.quadraticCurveTo(-0.12, -0.4, 0.02, -0.62);
    c.quadraticCurveTo(0.14, -0.38, 0.08, -0.2);
    c.closePath();
  }, 0.001);
  pen.box(color, -0.13, -0.24, 0.26, 0.18, 0.03, 0.08);
  pen.box(second, -0.05, -0.06, 0.1, 0.56, 0.04, 0.08);
  ctx.restore();
};

const plate: Prop = (pen, color, second, turn) => {
  const { ctx, look } = pen;
  ctx.save();
  ctx.rotate(Math.sin(turn) * 0.6);
  pen.ball(deep(look, color, 0.3), 0, 0.05, 0.56, 0.21, 0, 0.09);
  pen.disc(color, 0, 0, 0.56, 0.2);
  pen.disc(second, 0, 0.0, 0.42, 0.14);
  pen.disc(light(look, color, 0.4), 0, 0.01, 0.3, 0.095);
  ctx.restore();
};

const fish: Prop = (pen, color, second, turn) => {
  const { ctx, look } = pen;
  ctx.save();
  ctx.rotate(turn);
  pen.poly(second, [[0.3, 0], [0.62, -0.24], [0.54, 0], [0.62, 0.24]], 0.08);
  pen.form(color, (c) => {
    c.moveTo(-0.55, 0);
    c.quadraticCurveTo(-0.15, -0.36, 0.38, 0);
    c.quadraticCurveTo(-0.15, 0.36, -0.55, 0);
  }, 0.08);
  pen.arc(deep(look, color, 0.5), 0.045, -0.36, 0, 0.18, -0.9, 0.9);
  pen.disc(look.ink, -0.36, -0.05, 0.045);
  ctx.restore();
};

const ring: Prop = (pen, color, _second, turn) => {
  const { ctx, look } = pen;
  const wide = 0.18 + Math.abs(Math.cos(turn)) * 0.26;
  for (const [width, tint] of [[0.26, deep(look, color, 0.74)], [0.15, color]] as const) {
    ctx.strokeStyle = tint;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.ellipse(0, 0, wide, 0.44, 0.3, 0, TAU);
    ctx.stroke();
  }
};

const PROPS: readonly { draw: Prop; size: number; spin: number }[] = [
  { draw: ball, size: 0.155, spin: 1 },
  { draw: club, size: 0.23, spin: 2 },
  { draw: torch, size: 0.215, spin: 1 },
  { draw: plate, size: 0.19, spin: 1 },
  { draw: fish, size: 0.2, spin: 1.5 },
  { draw: ring, size: 0.2, spin: 1.5 },
];

// ── Performers, one unit tall, feet at (0, 0) ───────────────────────────────

interface Artist {
  skin: string;
  hair: string;
  suit: string;
  second: string;
  trim: string;
  hat: string;
  fur: string;
  kind: number;
}

interface Act {
  /** Left and right place where things are thrown and caught */
  hands: readonly [Dot, Dot];
  draw: (pen: Pen, who: Artist, missed: boolean) => void;
}

function ruff(pen: Pen, color: string, x: number, y: number, r: number, turn = 0) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  pen.form(color, (c) => {
    for (let i = 0; i <= 18; i++) {
      const a = (i / 18) * TAU;
      const far = r * (i % 2 ? 1 : 0.84);
      c.lineTo(Math.cos(a) * far, Math.sin(a) * far * 0.42);
    }
    c.closePath();
  }, RIM * 0.8);
  for (let i = 1; i < 9; i++) pen.line(deep(look, color, 0.3), 0.008, [Math.cos((i / 9) * Math.PI) * r * 0.45, Math.sin((i / 9) * Math.PI) * r * 0.18], [Math.cos((i / 9) * Math.PI) * r * 0.85, Math.sin((i / 9) * Math.PI) * r * 0.35]);
  ctx.restore();
}

const HATS: readonly ((pen: Pen, color: string, trim: string) => void)[] = [
  // Top hat; the middle of the brim is at (0, 0)
  (pen, color, trim) => {
    pen.box(color, -0.075, -0.17, 0.15, 0.17, [0.02, 0.02, 0, 0], RIM);
    pen.flat(trim, -0.075, -0.045, 0.15, 0.035);
    pen.ball(color, 0, 0, 0.13, 0.024, 0, RIM);
  },
  // Pointed hat with pompoms
  (pen, color, trim) => {
    pen.poly(color, [[-0.095, 0.01], [0.02, -0.25], [0.095, 0.01]], RIM);
    for (const [x, y] of [[0.0, -0.045], [0.012, -0.12]]) pen.disc(trim, x, y, 0.02);
    pen.ball(trim, 0.02, -0.25, 0.035, 0.035, 0, RIM);
  },
  // Bowler with a flower
  (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-0.08, 0);
      c.bezierCurveTo(-0.09, -0.14, 0.09, -0.14, 0.08, 0);
      c.closePath();
    }, RIM);
    pen.ball(color, 0, 0.002, 0.125, 0.02, 0, RIM);
    pen.line(pen.look.ink, 0.01, [0.05, -0.05], [0.09, -0.13]);
    for (let k = 0; k < 5; k++) pen.disc(trim, 0.09 + Math.cos((k / 5) * TAU) * 0.022, -0.135 + Math.sin((k / 5) * TAU) * 0.022, 0.016);
    pen.disc(pen.look.gold, 0.09, -0.135, 0.012);
  },
];

function face(pen: Pen, x: number, y: number, r: number, missed: boolean, side = 1) {
  const { look } = pen;
  const [dx, dy] = missed ? [side * 0.28, 0.2] : [0, -0.3];
  for (const s of [-1, 1]) {
    pen.disc(look.pale, x + s * r * 0.36, y - r * 0.06, r * 0.2, r * 0.24);
    pen.disc(look.ink, x + s * r * 0.36 + dx * r * 0.3, y - r * 0.06 + dy * r * 0.3, r * 0.12, r * 0.14);
  }
}

const juggler: Act = {
  hands: [[-0.33, -0.52], [0.33, -0.52]],
  draw: (pen, who, missed) => {
    const { ctx, look } = pen;
    const bone = (color: string, a: Dot, ra: number, b: Dot, rb: number) => pen.form(color, (c) => traceCapsule(c, a, ra, b, rb), RIM);
    const cover = (color: string, a: Dot, ra: number, b: Dot, rb: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      traceCapsule(ctx, a, ra, b, rb);
      ctx.fill();
    };
    const hip: Dot = [0, -0.41];
    const oneLeg = who.kind % 3 === 1;
    const long = who.kind % 2 === 0;
    // Legs, one in each colour of the suit
    for (const side of [1, -1]) {
      const from: Dot = [side * 0.052, -0.4];
      const foot: Dot = oneLeg && side > 0 ? [0.08, -0.2] : [side * (oneLeg ? 0.01 : 0.085), -0.03];
      const { joint: knee, end } = joint(from, foot, 0.2, 0.2, oneLeg && side > 0 ? -1 : -side);
      const cloth = side > 0 ? who.second : who.suit;
      bone(cloth, knee, 0.05, between(knee, end, 0.9), 0.036);
      bone(who.hat, [end[0], end[1]], 0.034, [end[0] + side * 0.06, end[1] + (oneLeg && side > 0 ? 0.03 : 0.004)], 0.03);
      pen.disc(who.trim, end[0] + side * 0.085, end[1] - 0.016, 0.018);
      bone(cloth, from, 0.066, knee, 0.052);
      cover(cloth, between(knee, from, 0.25), 0.054, between(knee, end, 0.3), 0.046);
    }
    // Body in two halves
    const body = (c: Ctx) => {
      c.moveTo(-0.055, -0.7);
      c.quadraticCurveTo(-0.13, -0.69, -0.13, -0.63);
      c.quadraticCurveTo(-0.115, -0.5, -0.1, -0.38);
      c.quadraticCurveTo(0, -0.34, 0.1, -0.38);
      c.quadraticCurveTo(0.115, -0.5, 0.13, -0.63);
      c.quadraticCurveTo(0.13, -0.69, 0.055, -0.7);
      c.closePath();
    };
    bone(who.skin, [0, -0.68], 0.042, [0, -0.76], 0.038);
    pen.form(who.suit, body, RIM);
    ctx.save();
    ctx.beginPath();
    body(ctx);
    ctx.clip();
    if (long) {
      pen.flat(who.second, 0, -0.72, 0.2, 0.4);
      for (let row = 0; row < 4; row++) {
        for (const x of [-0.068, 0.0, 0.068]) {
          const y = -0.665 + row * 0.085;
          pen.facet(x < 0 ? who.second : x > 0 ? who.suit : who.trim, [x, y - 0.034], [x + 0.022, y], [x, y + 0.034], [x - 0.022, y]);
        }
      }
    } else {
      // Waistcoat over a light shirt
      pen.facet(look.pale, [-0.055, -0.71], [0.055, -0.71], [0, -0.5]);
      pen.line(who.trim, 0.016, [-0.06, -0.71], [0, -0.5], [0.06, -0.71]);
      for (const y of [-0.46, -0.41]) pen.disc(who.trim, 0, y, 0.013);
      pen.flat(withAlpha(look.ink, 0.14), 0.05, -0.72, 0.2, 0.4);
    }
    ctx.restore();
    pen.line(who.trim, 0.03, [-0.098, -0.39], [0, -0.372], [0.098, -0.39]);
    // Arms with wide cuffs
    for (const [i, side] of [-1, 1].entries()) {
      const from: Dot = [side * 0.1, -0.645];
      const hand = juggler.hands[i];
      const reach: Dot = missed && side > 0 ? [0.32, -0.4] : [hand[0], hand[1] + 0.025];
      const { joint: elbow, end } = joint(from, reach, 0.16, 0.16, side);
      const cloth = long ? (side > 0 ? who.second : who.suit) : look.pale;
      bone(cloth, elbow, 0.042, between(elbow, end, 0.78), 0.044);
      bone(cloth, from, 0.052, elbow, 0.043);
      cover(cloth, between(elbow, from, 0.25), 0.043, between(elbow, end, 0.3), 0.041);
      pen.ball(who.skin, ...end, 0.042, 0.036, 0, RIM);
      pen.line(who.skin, 0.022, [end[0] - 0.02, end[1] - 0.01], [end[0] - 0.036, end[1] - 0.034]);
      pen.line(who.skin, 0.022, [end[0] + 0.02, end[1] - 0.01], [end[0] + 0.036, end[1] - 0.034]);
    }
    ruff(pen, look.pale, 0, -0.71, 0.125);
    // Head
    const [hx, hy] = [0, -0.83];
    if (who.kind % 4 < 2) for (const side of [-1, 1]) for (const [x, y] of [[0.1, 0.0], [0.115, -0.035], [0.09, -0.05]]) pen.ball(who.hair, hx + side * x, hy + y, 0.042, 0.04, 0, RIM * 0.8);
    else pen.form(who.hair, (c) => c.roundRect(-0.115, hy - 0.08, 0.23, 0.15, 0.06), RIM);
    pen.ball(who.skin, hx, hy, 0.098, 0.102, 0, RIM);
    face(pen, hx, hy, 0.1, missed);
    for (const side of [-1, 1]) pen.disc(withAlpha(who.trim === look.pale ? who.hat : who.trim, 0.55), hx + side * 0.06, hy + 0.036, 0.02, 0.016);
    if (missed) pen.ball(look.ink, hx + 0.012, hy + 0.062, 0.02, 0.024, 0, 0.004);
    else pen.arc(deep(look, who.skin, 0.65), 0.013, hx, hy + 0.034, 0.036, 0.12 * Math.PI, 0.88 * Math.PI);
    pen.ball(who.hat, hx, hy + 0.022, 0.021, 0.02, 0, 0.012);
    ctx.save();
    ctx.translate(hx, hy - 0.082);
    ctx.rotate(who.kind % 2 ? 0.12 : -0.1);
    HATS[who.kind % 3](pen, who.hat, contrastingColor(who.hat, [who.trim, look.pale, look.ink], 1.4));
    ctx.restore();
  },
};

const bear: Act = {
  hands: [[-0.37, -0.55], [0.37, -0.55]],
  draw: (pen, who, missed) => {
    const { ctx, look } = pen;
    const { fur } = who;
    const snout = light(look, fur, 0.5);
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.13, -0.09, 0.105, 0.1, 0, RIM);
      pen.ball(snout, side * 0.15, -0.045, 0.062, 0.05, 0, RIM * 0.8);
    }
    pen.ball(fur, 0, -0.34, 0.225, 0.265, 0, RIM);
    pen.disc(snout, 0, -0.3, 0.14, 0.18);
    // Waistcoat
    for (const side of [-1, 1]) {
      pen.form(who.suit, (c) => {
        c.moveTo(side * 0.06, -0.58);
        c.quadraticCurveTo(side * 0.2, -0.54, side * 0.222, -0.36);
        c.quadraticCurveTo(side * 0.226, -0.24, side * 0.19, -0.18);
        c.quadraticCurveTo(side * 0.11, -0.22, side * 0.08, -0.32);
        c.closePath();
      }, RIM);
      pen.disc(who.trim, side * 0.108, -0.31, 0.018);
    }
    for (const [i, side] of [-1, 1].entries()) {
      const hand = bear.hands[i];
      pen.form(fur, (c) => traceCapsule(c, [side * 0.17, -0.48], 0.075, [hand[0], hand[1] + 0.04], 0.062), RIM);
      pen.disc(snout, hand[0], hand[1] + 0.03, 0.032, 0.026);
    }
    const y = -0.73;
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.14, y - 0.13, 0.062, 0.062, 0, RIM);
      pen.disc(snout, side * 0.14, y - 0.125, 0.034);
    }
    pen.ball(fur, 0, y, 0.185, 0.17, 0, RIM);
    ruff(pen, look.pale, 0, y + 0.17, 0.18);
    face(pen, 0, y - 0.02, 0.14, missed);
    pen.ball(snout, 0, y + 0.062, 0.085, 0.066, 0, RIM * 0.7);
    pen.disc(look.ink, 0, y + 0.03, 0.03, 0.021);
    if (missed) pen.disc(look.ink, 0, y + 0.088, 0.018, 0.022);
    else pen.arc(look.ink, 0.012, 0, y + 0.055, 0.035, 0.15 * Math.PI, 0.85 * Math.PI);
    // Fez
    ctx.save();
    ctx.translate(0.03, y - 0.15);
    ctx.rotate(0.14);
    pen.poly(who.hat, [[-0.07, 0.01], [-0.05, -0.11], [0.05, -0.11], [0.07, 0.01]], RIM);
    pen.line(who.trim, 0.014, [0, -0.112], [0.075, -0.1], [0.085, -0.04]);
    pen.ball(who.trim, 0.086, -0.03, 0.015, 0.02, 0, 0.012);
    ctx.restore();
  },
};

const seal: Act = {
  hands: [[-0.1, -0.84], [0.36, -0.5]],
  draw: (pen, who, missed) => {
    const { ctx, look } = pen;
    const skin = who.fur;
    const belly = light(look, skin, 0.42);
    // Tail
    pen.form(skin, (c) => {
      c.moveTo(0.26, -0.1);
      c.bezierCurveTo(0.36, -0.12, 0.38, -0.2, 0.36, -0.3);
      c.quadraticCurveTo(0.42, -0.24, 0.43, -0.19);
      c.quadraticCurveTo(0.48, -0.24, 0.54, -0.24);
      c.bezierCurveTo(0.5, -0.1, 0.42, -0.02, 0.28, -0.0);
      c.closePath();
    }, RIM);
    // Raised flipper
    pen.form(skin, (c) => {
      c.moveTo(-0.01, -0.38);
      c.quadraticCurveTo(0.14, -0.48, 0.3, -0.49);
      c.quadraticCurveTo(0.42, -0.47, 0.32, -0.4);
      c.quadraticCurveTo(0.16, -0.32, 0.06, -0.24);
      c.closePath();
    }, RIM);
    const body = (c: Ctx) => {
      c.moveTo(-0.2, 0);
      c.bezierCurveTo(-0.33, -0.14, -0.24, -0.38, -0.2, -0.52);
      c.bezierCurveTo(-0.23, -0.62, -0.2, -0.7, -0.13, -0.78);
      c.quadraticCurveTo(-0.09, -0.81, -0.06, -0.77);
      c.bezierCurveTo(0.02, -0.7, 0.03, -0.6, 0.0, -0.5);
      c.bezierCurveTo(0.04, -0.32, 0.18, -0.22, 0.33, -0.1);
      c.quadraticCurveTo(0.34, 0.0, 0.22, 0.0);
      c.closePath();
    };
    pen.form(skin, body, RIM);
    ctx.save();
    ctx.beginPath();
    body(ctx);
    ctx.clip();
    pen.disc(belly, -0.23, -0.2, 0.13, 0.27, 0.1);
    pen.disc(light(look, skin, 0.3), 0.04, -0.33, 0.028, 0.12, -0.35);
    ctx.restore();
    pen.form(skin, (c) => {
      c.moveTo(-0.16, -0.14);
      c.quadraticCurveTo(-0.28, -0.1, -0.36, 0.02);
      c.quadraticCurveTo(-0.22, 0.05, -0.08, -0.02);
      c.closePath();
    }, RIM);
    ruff(pen, who.suit, -0.1, -0.5, 0.15, 0.06);
    pen.ball(look.ink, -0.095, -0.795, 0.03, 0.022, 0.2, 0.01);
    for (const [x, y] of [[-0.145, -0.665], [-0.035, -0.665]]) {
      pen.disc(look.pale, x, y, 0.024, 0.028);
      pen.disc(look.ink, x + (missed ? 0.008 : 0), y + (missed ? 0.01 : -0.007), 0.016, 0.018);
    }
    for (const side of [-1, 1]) for (const dy of [0.0, 0.03]) pen.line(deep(look, skin, 0.7), 0.007, [-0.092 + side * 0.04, -0.74 + dy], [-0.092 + side * 0.15, -0.76 + dy * 2]);
    pen.arc(deep(look, skin, 0.7), 0.01, -0.092, -0.735, 0.03, 0.15 * Math.PI, 0.85 * Math.PI);
  },
};

const ACTS: readonly Act[] = [juggler, seal, juggler, bear];

/** Round stool, `tall` high, its seat at y = 0 */
function drawStool(pen: Pen, color: string, second: string, tall: number) {
  const { look } = pen;
  const [top, low] = [0.27, 0.35];
  const side = (c: Ctx) => {
    c.moveTo(-top, 0);
    c.lineTo(-low, tall);
    c.quadraticCurveTo(0, tall + 0.1, low, tall);
    c.lineTo(top, 0);
    c.closePath();
  };
  pen.form(color, side, RIM);
  const n = 6;
  for (let i = 0; i < n; i++) {
    const at = (k: number, r: number, y: number): Dot => [Math.sin((k / n - 0.5) * Math.PI * 0.94) * r, y + Math.cos((k / n - 0.5) * Math.PI * 0.94) * 0.045 * (y / tall)];
    pen.facet(i % 2 ? second : color, at(i, top, 0.02), at(i + 1, top, 0.02), at(i + 1, low, tall), at(i, low, tall));
    if (i % 2 === 0) {
      const [x, y] = [(at(i, top, tall * 0.5)[0] + at(i + 1, low, tall * 0.5)[0]) / 2, tall * 0.56];
      pen.facet(second, [x, y - 0.06], [x + 0.034, y], [x, y + 0.06], [x - 0.034, y]);
    }
  }
  pen.facet(withAlpha(look.ink, 0.16), [0.12, 0], [top, 0], [low, tall], [0.17, tall + 0.04]);
  pen.curve(look.gold, 0.034, [-low, tall - 0.01], [-low * 0.5, tall + 0.05], [low * 0.5, tall + 0.05], [low, tall - 0.01]);
  pen.ball(light(look, color, 0.4), 0, 0, top + 0.02, 0.055, 0, RIM);
  pen.disc(light(look, second, 0.25), 0, 0, top - 0.05, 0.034);
}

/** Way of a thing from hand to hand; `t` runs from 0 to 1, and past 1 when nobody catches it */
const flight = (a: Dot, b: Dot, high: number, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) - 4 * high * t * (1 - t)];

// scheme-mode: overlay — performers, props and spotlights stand before tent stripes in tones of the background colour
export const jugglingArcCircus: PatternGenerator = {
  name: 'juggling-arc-circus',
  displayName: 'Juggling Arc Circus',
  description:
    'Jugglers, seals and bears on round stools keep balls, clubs, torches, plates, rings and fish in the air on crossing arcs with faint trails, under a striped big top with spotlights and bulbs, and one ball has just been missed. Circus, show, carnival.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const actSize = getParam(options, paramDefs, 'actSize');
    const props = getParam(options, paramDefs, 'props');
    const arcs = getParam(options, paramDefs, 'arcs');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single ? [0.12, 0.62, 0.36].map((by) => lerpColor(ink, pale, night ? by * 0.75 + 0.25 : by)) : strong;
    const warm = hasWarmth(fgColors) && !single;
    const look: Look = {
      bg,
      ink,
      pale,
      metal: lerpColor(ink, pale, 0.72),
      gold: single ? lerpColor(ink, pale, 0.76) : nearestHue(brights, 45),
      brights,
    };
    const skins = warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : [0.92, 0.72, 0.82].map((by) => lerpColor(ink, pale, by));
    const hairs = warm ? ['#3a2a24', '#8a4a2a', '#1f1d1f', '#d9a24e'] : [0.08, 0.3, 0.02].map((by) => lerpColor(ink, pale, by));
    const furs = warm ? ['#8d5a3a', '#6f4630', '#a9744a'] : [0.45, 0.32, 0.56].map((by) => lerpColor(ink, pale, by));
    const seals = [lerpColor(ink, pale, 0.42), lerpColor(ink, pale, 0.54), lerpColor(lerpColor(ink, pale, 0.45), single ? pale : nearestHue(brights, 210), 0.35)];
    const place = forkPlaces(rand);
    const [shiftX, firstAct, firstProp, firstColour, tentRoll, step, missRoll, apexRoll] = rolls(place(0), 8);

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

    // ── Tent: stripes run from the top of the roof to the eaves and straight down the wall
    const [col, row, tall] = [COL * actSize, ROW * actSize, TALL * actSize];
    const rows = Math.max(1, Math.floor((halfY * 2 - 0.16) / row));
    const eave = Math.min(-halfY + 0.24 + Math.max(0, halfY * 2 - 0.16 - rows * row) * 0.75, halfY - 0.7);
    const apex: Dot = [(apexRoll - 0.5) * halfX * 0.7, -halfY - 0.16 - (eave + halfY) * 0.25];
    const dye = brights[mod(Math.floor(tentRoll * 11), brights.length)];
    const other = single ? pale : brights[mod(Math.floor(tentRoll * 11) + 1 + Math.floor(step * 2), brights.length)];
    const canvas = night
      ? [lerpColor(bg, dye, 0.42), lerpColor(bg, pale, 0.09), lerpColor(bg, other, 0.3), lerpColor(bg, pale, 0.09)]
      : [lerpColor(bg, dye, single ? 0.32 : 0.58), lerpColor(bg, pale, 0.6), lerpColor(bg, other, single ? 0.18 : 0.42), lerpColor(bg, pale, 0.6)];
    const stripe = 0.135;
    const from = Math.floor(-outX / stripe) - 1;
    const to = Math.ceil(outX / stripe) + 1;
    for (let i = from * 4; i <= to * 4; i++) {
      const [a, b] = [(i + shiftX) * stripe, (i + 1 + shiftX) * stripe];
      const color = canvas[mod(i, 4)];
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = thin;
      ctx.beginPath();
      ctx.moveTo(...apex);
      const sag = (x: number): Dot => [mix(apex[0], x, 0.5), mix(apex[1], eave, 0.62)];
      ctx.quadraticCurveTo(...sag(a), a, eave);
      ctx.lineTo(b, eave);
      ctx.quadraticCurveTo(...sag(b), ...apex);
      ctx.fill();
      ctx.stroke();
      if (i < from || i > to) continue;
      ctx.fillStyle = lerpColor(color, ink, night ? 0.22 : 0.1);
      ctx.fillRect(a, eave, stripe + thin, outY * 2 + 1);
      // Fold in the cloth
      ctx.fillStyle = withAlpha(ink, night ? 0.2 : 0.07);
      ctx.fillRect(b - stripe * 0.2, eave, stripe * 0.2, outY * 2 + 1);
    }
    // Behind the roof when the picture is cropped from something larger
    ctx.fillStyle = lerpColor(bg, dye, 0.3);
    if (outY > halfY + 0.3) ctx.fillRect(-outX, -outY, outX * 2, outY + apex[1]);

    // ── Rings one above the other. The edge of a ring bows toward the viewer.
    const bow = (x: number) => 0.05 * Math.min(1, halfX) * Math.cos(Math.min(1.4, Math.abs(x / Math.max(halfX, 0.5))) * 1.1);
    const floorAt = (level: number, x: number) => halfY - 0.105 - level * row + bow(x) - 0.03;
    const slot = (level: number, i: number) => (i + (shiftX - 0.5) * 0.7 + mod(level, 2) * 0.5) * col;

    // One act near the middle of the picture misses a throw.
    const actOf = (level: number, i: number) => {
      const [swap] = rolls(place(4, level, i), 1);
      return ACTS[mod(Math.floor(firstAct * 4) + i + level * 3 + (swap < 0.25 ? 1 : 0), ACTS.length)];
    };
    let miss = [0, 0];
    let missGap = Infinity;
    const cols = Math.ceil(outX / col) + 1;
    for (let level = 0; level < rows; level++) {
      for (let i = -cols; i <= cols; i++) {
        const gap = Math.hypot(slot(level, i) - (missRoll - 0.5) * halfX * 0.9, (floorAt(level, 0) - 0.3) * 0.7);
        if (gap < missGap && actOf(level, i) !== seal) [miss, missGap] = [[level, i], gap];
      }
    }

    const lamps: { x: number; aim: Dot; color: string }[] = [];
    const levels = Math.ceil((outY - halfY) / row) + rows;
    for (let level = levels; level >= 0; level--) {
      if (level >= rows && outY <= halfY + 0.2) continue;
      if (level >= rows) continue;
      // Spotlights fall on this ring from behind the eaves.
      for (let i = -cols; i <= cols; i++) {
        const [chance, side] = rolls(place(1, level, i), 2);
        if (chance > 0.42) continue;
        const x = slot(level, i);
        const y = floorAt(level, x);
        const top: Dot = [x + (side < 0.5 ? -1 : 1) * (0.35 + side * 0.5), eave - 0.02];
        lamps.push({ x: top[0], aim: [x, y], color: chance < 0.2 ? pale : look.gold });
        ctx.fillStyle = withAlpha(chance < 0.2 ? pale : lerpColor(look.gold, pale, 0.5), night ? 0.17 : 0.3);
        ctx.beginPath();
        ctx.moveTo(top[0] - 0.02, top[1]);
        ctx.lineTo(x - 0.24 * actSize, y);
        ctx.ellipse(x, y, 0.24 * actSize, 0.035, 0, Math.PI, 0, true);
        ctx.lineTo(top[0] + 0.02, top[1]);
        ctx.fill();
      }
      // Sand and painted curb
      const curb = brights[mod(level + Math.floor(firstColour * 11), brights.length)];
      const curb2 = contrastingColor(curb, [pale, look.gold, ink], 1.35);
      const edge = (dy: number) => {
        ctx.beginPath();
        for (let k = 0; k <= 40; k++) {
          const x = mix(-outX, outX, k / 40);
          ctx.lineTo(x, floorAt(level, x) + dy);
        }
        ctx.lineTo(outX, outY + 1);
        ctx.lineTo(-outX, outY + 1);
        ctx.closePath();
      };
      ctx.fillStyle = lerpColor(ink, bg, night ? 0.1 : 0.3);
      edge(-0.05);
      ctx.fill();
      ctx.fillStyle = lerpColor(lerpColor(warm ? '#e0bd86' : pale, bg, 0.3), ink, night ? 0.35 : 0.04);
      edge(-0.045);
      ctx.fill();
      ctx.fillStyle = lerpColor(curb, ink, 0.7);
      edge(0.03);
      ctx.fill();
      ctx.fillStyle = lerpColor(curb, pale, 0.35);
      edge(0.034);
      ctx.fill();
      ctx.fillStyle = curb;
      edge(0.052);
      ctx.fill();
      const tile = 0.105;
      for (let k = Math.floor(-outX / tile) - 1; k * tile < outX; k++) {
        const x = (k + 0.5 + shiftX) * tile;
        const y = floorAt(level, x) + 0.052;
        ctx.fillStyle = curb2;
        ctx.beginPath();
        ctx.moveTo(x - tile / 2, y + CURB * 0.98);
        ctx.lineTo(x, y + 0.006);
        ctx.lineTo(x + tile / 2, y + CURB * 0.98);
        ctx.fill();
        if (0.012 * unit > 1.4) {
          ctx.fillStyle = lerpColor(look.gold, pale, 0.5);
          ctx.beginPath();
          ctx.arc(x + tile / 2, y + CURB * 0.3, 0.012, 0, TAU);
          ctx.fill();
        }
      }
      // Below the curb the tent wall of the next ring begins again.
      if (level > 0) {
        for (let i = from; i <= to; i++) {
          const a = (i + shiftX) * stripe;
          const color = canvas[mod(i + level * 1, 4)];
          const y = (x: number) => floorAt(level, x) + 0.052 + CURB;
          ctx.fillStyle = lerpColor(color, ink, night ? 0.22 : 0.1);
          ctx.beginPath();
          ctx.moveTo(a, y(a));
          ctx.lineTo(a + stripe + thin, y(a + stripe));
          ctx.lineTo(a + stripe + thin, outY + 1);
          ctx.lineTo(a, outY + 1);
          ctx.fill();
          ctx.fillStyle = withAlpha(ink, night ? 0.2 : 0.07);
          ctx.fillRect(a + stripe * 0.8, y(a) - 0.004, stripe * 0.2, outY * 2);
        }
        ctx.fillStyle = withAlpha(ink, night ? 0.36 : 0.2);
        ctx.beginPath();
        for (let k = 0; k <= 40; k++) ctx.lineTo(mix(-outX, outX, k / 40), floorAt(level, mix(-outX, outX, k / 40)) + 0.05 + CURB);
        for (let k = 40; k >= 0; k--) ctx.lineTo(mix(-outX, outX, k / 40), floorAt(level, mix(-outX, outX, k / 40)) + 0.085 + CURB);
        ctx.fill();
      }
    }

    // ── Eaves with scallops and bulbs, over the roof and under the acts
    const scallop = stripe;
    for (let i = from; i <= to; i++) {
      const a = (i + shiftX) * scallop;
      const color = i % 2 ? dye : contrastingColor(dye, [pale, ink], 1.3);
      ctx.fillStyle = lerpColor(color, ink, 0.7);
      ctx.beginPath();
      ctx.arc(a + scallop / 2, eave + 0.018, scallop / 2 + 0.003, 0, Math.PI);
      ctx.fill();
      ctx.fillStyle = lerpColor(color, bg, 0.12);
      ctx.beginPath();
      ctx.arc(a + scallop / 2, eave + 0.016, scallop / 2 - 0.004, 0, Math.PI);
      ctx.fill();
    }
    ctx.fillStyle = lerpColor(look.gold, ink, 0.6);
    ctx.fillRect(-outX, eave - 0.014, outX * 2, 0.036);
    ctx.fillStyle = look.gold;
    ctx.fillRect(-outX, eave - 0.009, outX * 2, 0.026);
    for (let i = from; i <= to; i++) {
      ctx.fillStyle = lerpColor(look.gold, pale, 0.8);
      ctx.beginPath();
      ctx.arc((i + shiftX) * scallop, eave + 0.004, 0.016, 0, TAU);
      ctx.fill();
    }
    for (const { x, aim, color } of lamps) {
      if (!visible(x, eave, 0.2)) continue;
      boxed(x, eave - 0.012, 0.1, Math.atan2(aim[1] - eave, aim[0] - x) - Math.PI / 2, false, (pen) => {
        pen.box(lerpColor(ink, pale, 0.25), -0.24, -0.42, 0.48, 0.5, 0.12, 0.07);
        pen.poly(lerpColor(ink, pale, 0.38), [[-0.26, 0.04], [0.26, 0.04], [0.36, 0.28], [-0.36, 0.28]], 0.07);
        pen.disc(lerpColor(color, pale, 0.6), 0, 0.28, 0.33, 0.09);
      });
    }

    // ── The acts
    for (let level = rows - 1; level >= 0; level--) {
      const order: { x: number; i: number }[] = [];
      for (let i = -cols; i <= cols; i++) order.push({ x: slot(level, i), i });
      // Neighbours throw to each other on wide curves that cross over the gap.
      const hands = new Map<number, readonly [Dot, Dot]>();
      const passes: (() => void)[] = [];
      for (const { x, i } of order) {
        const base = floorAt(level, x);
        if (!visible(x, base - 0.4 * actSize, 0.55 * actSize)) continue;
        const [rise, mirrorRoll, phase, high, tintA, tintB, tintC, skin, hair, kind, wide] = rolls(place(2, level, i), 11);
        const act = actOf(level, i);
        const missed = level === miss[0] && i === miss[1];
        const mirror = !missed && mirrorRoll < 0.5;
        const stoolTall = STOOL * (0.5 + rise * rise * 1.5);
        const y = base - stoolTall * tall;
        const suit = brights[mod(Math.floor(tintA * 17), brights.length)];
        const second = contrastingColor(suit, [pick(withoutColor(brights, suit), tintB), pale, ink], 1.35);
        const who: Artist = {
          skin: pick(skins, skin),
          hair: pick(hairs, hair),
          suit,
          second,
          trim: contrastingColor(suit, [look.gold, pale, ink], 1.5),
          hat: contrastingColor(pick(skins, skin), [pick(withoutColor(brights, suit), tintC), second, ink], 1.3),
          fur: act === seal ? pick(seals, tintB) : pick(furs, tintB),
          kind: Math.floor(kind * 24),
        };
        const stool = brights[mod(Math.floor(tintC * 13) + 1, brights.length)];
        ctx.fillStyle = withAlpha(ink, night ? 0.45 : 0.24);
        ctx.beginPath();
        ctx.ellipse(x + 0.03 * actSize, base + 0.004, tall * 0.42, 0.016, 0, 0, TAU);
        ctx.fill();
        boxed(x, y, tall, 0, false, (pen) => drawStool(pen, stool, contrastingColor(stool, [pale, look.gold, ink], 1.4), stoolTall));

        // The curves things fly on: out of one hand near the body, into the other from outside
        const [left, right] = act.hands;
        const lift = (0.84 + high * 0.34) * arcs - (stoolTall - STOOL) * 0.8;
        const inner = act === seal ? 0 : 0.05;
        const outer = act === seal ? 0.04 : 0.07 + wide * 0.05;
        const ways: readonly (readonly [Dot, Dot, number])[] = [
          [[left[0] + inner, left[1]], [right[0] + outer, right[1]], lift],
          [[right[0] - inner, right[1]], [left[0] - outer, left[1]], act === seal ? lift * 0.6 : lift * 0.93],
        ];
        const choice = mod(Math.floor(firstProp * 6) + i * (1 + Math.floor(step * 2) * 4) + level * 2, PROPS.length);
        const { draw, size, spin } = PROPS[act === seal && (choice === 2 || choice === 1) ? (choice === 1 ? 4 : 0) : missed ? 0 : choice];
        const tints = [suit, ...withoutColor(brights, suit)];
        const trail = contrastingColor(canvas[1], [ink, pale], 2);
        const [handL, handR] = act.hands.map(([hx, hy]): Dot => [x + hx * tall * (mirror ? -1 : 1), y + hy * tall]);
        hands.set(i, mirror ? [handR, handL] : [handL, handR]);
        const [passes1, passPhase, passHigh] = rolls(place(3, level, i), 3);
        const before = hands.get(i - 1);
        const alone = missed || (level === miss[0] && i - 1 === miss[1]);
        if (before && !alone && passes1 < 0.6) {
          const [a, b] = [before[1], hands.get(i)![0]];
          const high = tall * (0.8 + passHigh * 0.3) * arcs;
          const over = tall * 0.12;
          const lanes: readonly (readonly [Dot, Dot, number])[] = [
            [[a[0] - over, a[1]], [b[0] + over, b[1]], high],
            [[b[0] + over * 0.2, b[1]], [a[0] - over * 0.2, a[1]], high * 0.72],
          ];
          for (const [p, q, h] of lanes) {
            ctx.beginPath();
            for (let k = 0; k <= 30; k++) ctx.lineTo(...flight(p, q, h, k / 30));
            ctx.strokeStyle = withAlpha(contrastingColor(canvas[1], [ink, pale], 2), 0.42);
            ctx.lineWidth = Math.max(0.0045, 0.9 * thin);
            ctx.lineCap = 'round';
            ctx.setLineDash([0.01, 0.016]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          const many = Math.max(2, Math.round(props / 2));
          const thing = PROPS[mod(Math.floor(firstProp * 6) + i * 5 + level, PROPS.length)];
          passes.push(() => {
            for (let n = 0; n < many; n++) {
              const [p, q, h] = lanes[n % 2];
              const each = Math.ceil((many - (n % 2)) / 2);
              const t = 0.12 + ((Math.floor(n / 2) + passPhase) / each) * 0.76;
              const [px, py] = flight(p, q, h, t);
              const color = brights[mod(n + i, brights.length)];
              boxed(px, py, tall * thing.size, 0, false, (pen) => thing.draw(pen, color, contrastingColor(color, [pale, look.gold, ink], 1.4), t * TAU * thing.spin + passPhase * 3));
            }
          });
        }
        boxed(x, y, tall, 0, mirror, (pen) => {
          for (const [a, b, h] of ways) {
            ctx.beginPath();
            for (let k = 0; k <= 30; k++) ctx.lineTo(...flight(a, b, h, k / 30));
            ctx.strokeStyle = withAlpha(trail, 0.42);
            ctx.lineWidth = Math.max(0.013, 0.9 / pen.pixel);
            ctx.lineCap = 'round';
            ctx.setLineDash([0.03, 0.045]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        });
        boxed(x, y, tall, 0, mirror, (pen) => act.draw(pen, who, missed));
        boxed(x, y, tall, 0, mirror, (pen) => {
          for (let n = 0; n < props; n++) {
            const [a, b, h] = ways[n % 2];
            // Equal steps in time, so things are close together where they are slow
            const each = Math.ceil((props - (n % 2)) / 2);
            const t = ((Math.floor(n / 2) + mod(phase + (n % 2) * 0.5, 1)) / each) * 0.96 + 0.02;
            const lost = missed && n === 0;
            const now = lost ? 1.13 + phase * 0.03 : t;
            const color = act === seal && draw === fish ? tints[mod(n + 1, tints.length)] : tints[mod(n, tints.length)];
            const tail: Dot[] = [];
            for (let k = 0; k <= 8; k++) tail.push(flight(a, b, h, Math.max(0, now - (1 - k / 8) * (lost ? 0.34 : 0.13))));
            ctx.fillStyle = withAlpha(color, night ? 0.5 : 0.42);
            ctx.beginPath();
            for (const [k, [px, py]] of tail.entries()) ctx.lineTo(px - size * 0.26 * (k / 8), py);
            for (let k = 8; k >= 0; k--) ctx.lineTo(tail[k][0] + size * 0.26 * (k / 8), tail[k][1]);
            ctx.fill();
            const [px, py] = flight(a, b, h, now);
            ctx.save();
            ctx.translate(px, py);
            ctx.scale(size, size);
            draw(new Pen(ctx, look, pen.pixel * size), color, contrastingColor(color, [pale, look.gold, ink], 1.4), (n % 2 ? -1 : 1) * now * TAU * spin + phase * 2);
            ctx.restore();
            if (lost) {
              // Startled strokes at the empty hand
              for (const k of [-0.5, 0, 0.5]) pen.line(trail, 0.016, [0.3 + Math.sin(k) * 0.07, -0.5 - Math.cos(k) * 0.07], [0.3 + Math.sin(k) * 0.12, -0.5 - Math.cos(k) * 0.12]);
            }
          }
        });
      }
      for (const pass of passes) pass();
    }
    ctx.restore();
  },
};
