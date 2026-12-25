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
  { type: 'slider', key: 'puppetSize', label: 'Puppet Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cast', label: 'Different Puppets', min: 2, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'scenery', label: 'Painted Scenery', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.85 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Room for one puppet, puppets on one stage, and height of a stage, in shares of the canvas's short side. */
const SLOT = 0.43;
const CAST = 4;
const DRAPE = 0.22;
const STAGE = SLOT * CAST + DRAPE;
const ROW = 1;
/** Heights on a stage, measured from its middle */
const FLOOR = 0.375;
const FRONT = 0.445;
const PELMET = -0.405;
const BAR = -0.285;
const TALL = 0.45;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  gold: string;
  wood: string;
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
const RIM = 0.022;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** Elbow or knee of a limb from `a` to `b`: it hangs on the lower side. */
function hang(a: Dot, b: Dot, first: number, second: number): { bend: Dot; end: Dot } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const real = Math.hypot(dx, dy) || 0.001;
  const far = Math.min(real, (first + second) * 0.99);
  const [ux, uy] = [dx / real, dy / real];
  const along = (first * first - second * second + far * far) / (2 * far);
  const out = Math.sqrt(Math.max(0, first * first - along * along)) * (ux >= 0 ? 1 : -1);
  return { bend: [a[0] + ux * along - uy * out, a[1] + uy * along + ux * out], end: [a[0] + ux * far, a[1] + uy * far] };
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

/** Bare wood where the paint has come off */
function chip(pen: Pen, x: number, y: number, r: number, turn: number) {
  if (r * pen.pixel < 1.2) return;
  const spots = [1, 0.55, 0.9, 0.5, 0.8, 0.6].map((far, i): Dot => [x + Math.cos(turn + (i / 6) * TAU) * r * far, y + Math.sin(turn + (i / 6) * TAU) * r * far * 0.8]);
  pen.facet(deep(pen.look, pen.look.wood, 0.35), ...spots.map(([px, py]): Dot => [px - r * 0.12, py - r * 0.16]));
  pen.facet(light(pen.look, pen.look.wood, 0.25), ...spots);
}

/** Lines of the grain from `a` to `b` */
function grain(pen: Pen, color: string, a: Dot, b: Dot, r: number, count = 2) {
  if (r * pen.pixel < 7) return;
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const [nx, ny] = [-(b[1] - a[1]) / far, (b[0] - a[0]) / far];
  for (let k = 0; k < count; k++) {
    const off = ((k + 0.5) / count - 0.5) * r * 1.3;
    const [p, q] = [between(a, b, 0.12 + 0.1 * (k % 2)), between(a, b, 0.86 - 0.14 * (k % 2))];
    const m = between(a, b, 0.5);
    pen.curve(withAlpha(deep(pen.look, color, 0.6), 0.42), Math.max(0.006, 0.7 / pen.pixel), [p[0] + nx * off, p[1] + ny * off], [m[0] + nx * off * 0.4, m[1] + ny * off * 0.4], [m[0] + nx * off * 1.5, m[1] + ny * off * 1.5], [q[0] + nx * off, q[1] + ny * off]);
  }
}

/** One turned piece of wood; it stops short of the pins at both ends. */
function piece(pen: Pen, color: string, a: Dot, ra: number, b: Dot, rb: number, worn = 0) {
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const [p, q] = [between(a, b, Math.min(0.4, (ra + 0.012) / far)), between(b, a, Math.min(0.4, (rb + 0.012) / far))];
  pen.form(color, (c) => traceCapsule(c, p, ra, q, rb), RIM);
  grain(pen, color, p, q, Math.min(ra, rb));
  if (worn > 0) chip(pen, ...between(p, q, 0.2 + worn * 0.6), 0.02 + worn * 0.008, worn * 9);
}

/** Wire loop and pin that join two pieces */
function pin(pen: Pen, [x, y]: Dot, r = 0.019) {
  pen.ball(pen.look.metal, x, y, r, r, 0, 0.014);
  pen.disc(pen.look.ink, x, y, r * 0.35);
}

// ── Puppets, one unit tall. The floor is at y = 0. ──────────────────────────

interface Pose {
  /** How far each hand and knee is pulled up, 0 to 1 */
  hands: readonly [number, number];
  knees: readonly [number, number];
  nod: number;
}

interface Maker {
  suit: string;
  second: string;
  trim: string;
  face: string;
  hair: string;
  /** Places of the chips */
  wear: number;
}

/** A string: the place it holds on the puppet, and the place along the handle, -1 to 1. `cross` is the second bar. */
interface String {
  at: Dot;
  bar: number;
  cross?: boolean;
}

interface Puppet {
  size: number;
  strings: (pose: Pose) => String[];
  draw: (pen: Pen, who: Maker, pose: Pose) => void;
}

function limbsOf(pose: Pose, wide = 0.13) {
  const arms = [-1, 1].map((side, i) => {
    const from: Dot = [side * wide, -0.69];
    const up = pose.hands[i];
    return { from, ...hang(from, [side * (0.24 + 0.09 * Math.sin(up * Math.PI)), -0.45 - up * 0.42], 0.155, 0.155) };
  });
  const legs = [-1, 1].map((side, i) => {
    const from: Dot = [side * 0.062, -0.345];
    const turn = 0.08 + pose.knees[i] * 1.25;
    const bend: Dot = [from[0] + Math.sin(turn) * 0.165 * side, from[1] + Math.cos(turn) * 0.165];
    return { from, bend, end: [bend[0] - side * 0.012 * pose.knees[i], bend[1] + 0.155] as Dot };
  });
  return { arms, legs };
}

const human = (pose: Pose): String[] => {
  const { arms, legs } = limbsOf(pose);
  return [
    { at: [-0.1, -0.93], bar: -0.24 },
    { at: [0.1, -0.93], bar: 0.24 },
    { at: arms[0].end, bar: -0.96 },
    { at: arms[1].end, bar: 0.96 },
    { at: legs[0].bend, bar: -0.9, cross: true },
    { at: legs[1].bend, bar: 0.9, cross: true },
  ];
};

function drawLegs(pen: Pen, pose: Pose, thigh: string, shin: string, shoe: string, r = 0.05) {
  for (const [i, { from, bend, end }] of limbsOf(pose).legs.entries()) {
    const side = i ? 1 : -1;
    pen.form(shoe, (c) => {
      c.moveTo(end[0] - side * 0.045, end[1] + 0.004);
      c.lineTo(end[0] + side * 0.03, end[1] + 0.004);
      c.quadraticCurveTo(end[0] + side * 0.13, end[1] + 0.012, end[0] + side * 0.125, end[1] + 0.058);
      c.lineTo(end[0] - side * 0.045, end[1] + 0.058);
      c.closePath();
    }, RIM);
    piece(pen, shin, bend, r * 0.86, end, r * 0.66, i ? 0.3 : 0);
    piece(pen, thigh, from, r * 1.1, bend, r * 0.95, i ? 0 : 0.5);
    pin(pen, end, 0.014);
    pin(pen, bend);
  }
}

function drawArms(pen: Pen, pose: Pose, upper: string, lower: string, hand: string, held: readonly [((p: Pen) => void)?, ((p: Pen) => void)?] = [], r = 0.043) {
  const { ctx } = pen;
  for (const [i, { from, bend, end }] of limbsOf(pose).arms.entries()) {
    const side = i ? 1 : -1;
    const tool = held[i];
    if (tool) {
      ctx.save();
      ctx.translate(...end);
      ctx.scale(side, 1);
      tool(pen);
      ctx.restore();
    }
    piece(pen, lower, bend, r * 0.92, end, r * 0.72, i ? 0 : 0.42);
    piece(pen, upper, from, r * 1.12, bend, r * 0.95, i ? 0.6 : 0);
    pen.ball(hand, ...end, 0.045, 0.042, 0, RIM);
    pen.line(deep(pen.look, hand, 0.6), 0.008, [end[0] - 0.012, end[1] + 0.012], [end[0] - 0.014, end[1] + 0.034]);
    pen.line(deep(pen.look, hand, 0.6), 0.008, [end[0] + 0.01, end[1] + 0.012], [end[0] + 0.012, end[1] + 0.034]);
    pin(pen, bend);
    pin(pen, from, 0.022);
  }
}

/** Round wooden head with a hinged jaw, centre at (0, 0) */
function drawFace(pen: Pen, who: Maker, cheeks: string, r = 0.115) {
  const { look } = pen;
  pen.ball(who.face, 0, 0, r, r * 1.08, 0, RIM);
  pen.line(deep(look, who.face, 0.55), 0.009, [-r * 0.36, r * 0.36], [-r * 0.36, r * 0.98]);
  pen.line(deep(look, who.face, 0.55), 0.009, [r * 0.36, r * 0.36], [r * 0.36, r * 0.98]);
  pen.line(deep(look, who.face, 0.72), 0.014, [-r * 0.35, r * 0.44], [0, r * 0.52], [r * 0.35, r * 0.44]);
  for (const side of [-1, 1]) {
    pen.disc(cheeks, side * r * 0.62, r * 0.32, r * 0.19, r * 0.17);
    pen.ball(look.pale, side * r * 0.38, -r * 0.14, r * 0.22, r * 0.25, 0, 0.01);
    pen.disc(look.ink, side * r * 0.36, -r * 0.1, r * 0.12, r * 0.14);
    pen.disc(look.pale, side * r * 0.33, -r * 0.16, r * 0.045);
  }
}

function drawTrunk(pen: Pen, color: string, hips: string, wear: number) {
  pen.form(hips, (c) => c.roundRect(-0.1, -0.415, 0.2, 0.085, [0.02, 0.02, 0.04, 0.04]), RIM);
  pen.form(color, (c) => {
    c.moveTo(-0.115, -0.735);
    c.quadraticCurveTo(0, -0.765, 0.115, -0.735);
    c.quadraticCurveTo(0.125, -0.58, 0.085, -0.43);
    c.lineTo(-0.085, -0.43);
    c.quadraticCurveTo(-0.125, -0.58, -0.115, -0.735);
    c.closePath();
  }, RIM);
  chip(pen, 0.07 - wear * 0.14, -0.46, 0.022, wear * 7);
  pin(pen, [0, -0.422], 0.013);
}

const nodded = (pen: Pen, pose: Pose, draw: () => void) => {
  pen.ctx.save();
  pen.ctx.translate(0, -0.875);
  pen.ctx.rotate(pose.nod * 0.14);
  draw();
  pen.ctx.restore();
};

const neck = (pen: Pen, color: string) => {
  pen.box(color, -0.032, -0.79, 0.064, 0.05, 0.012, RIM);
  pin(pen, [0, -0.755], 0.011);
};

const knight: Puppet = {
  size: 1,
  strings: human,
  draw: (pen, who, pose) => {
    const { look } = pen;
    const steel = look.metal;
    drawLegs(pen, pose, steel, steel, deep(look, steel, 0.3));
    neck(pen, who.face);
    drawTrunk(pen, steel, who.suit, who.wear);
    // Painted coat over the breastplate
    pen.poly(who.suit, [[-0.07, -0.745], [0.07, -0.745], [0.078, -0.44], [0, -0.4], [-0.078, -0.44]], 0.012);
    pen.facet(who.trim, [0, -0.7], [0.048, -0.61], [0, -0.52], [-0.048, -0.61]);
    chip(pen, -0.045, -0.48, 0.017, who.wear * 5);
    drawArms(pen, pose, steel, steel, deep(look, steel, 0.16), [
      // Shield
      (p) => {
        p.form(who.second, (c) => {
          c.moveTo(-0.115, -0.13);
          c.quadraticCurveTo(0, -0.17, 0.115, -0.13);
          c.quadraticCurveTo(0.125, 0.07, 0, 0.16);
          c.quadraticCurveTo(-0.125, 0.07, -0.115, -0.13);
        }, RIM);
        p.facet(contrastingColor(who.second, [look.pale, look.gold, look.ink], 1.4), [-0.022, -0.14], [0.022, -0.14], [0.022, 0.13], [-0.022, 0.13]);
        p.facet(contrastingColor(who.second, [look.pale, look.gold, look.ink], 1.4), [-0.11, -0.06], [0.11, -0.06], [0.11, -0.016], [-0.11, -0.016]);
        chip(p, 0.065, 0.05, 0.02, who.wear * 8);
      },
      // Blunt wooden sword with a rounded tip
      (p) => {
        p.box(light(look, look.wood, 0.3), -0.028, -0.36, 0.056, 0.33, [0.028, 0.028, 0, 0], RIM);
        p.line(deep(look, look.wood, 0.4), 0.008, [0, -0.31], [0, -0.07]);
        p.box(look.gold, -0.085, -0.055, 0.17, 0.034, 0.014, RIM * 0.8);
        p.box(look.gold, -0.017, -0.02, 0.034, 0.09, 0.014, RIM * 0.8);
      },
    ]);
    nodded(pen, pose, () => {
      drawFace(pen, who, withAlpha(who.suit === look.metal ? who.second : who.suit, 0.6));
      // Helmet with its visor up
      pen.form(steel, (c) => {
        c.moveTo(-0.135, 0.08);
        c.bezierCurveTo(-0.16, -0.19, 0.16, -0.19, 0.135, 0.08);
        c.lineTo(0.095, 0.085);
        c.quadraticCurveTo(0.11, -0.055, 0, -0.058);
        c.quadraticCurveTo(-0.11, -0.055, -0.095, 0.085);
        c.closePath();
      }, RIM);
      pen.form(light(look, steel, 0.4), (c) => {
        c.moveTo(-0.13, -0.05);
        c.quadraticCurveTo(0, -0.13, 0.13, -0.05);
        c.lineTo(0.118, -0.098);
        c.quadraticCurveTo(0, -0.18, -0.118, -0.098);
        c.closePath();
      }, RIM * 0.8);
      for (const x of [-0.06, -0.02, 0.02, 0.06]) pen.line(look.ink, 0.009, [x, -0.096 + Math.abs(x) * 0.2], [x * 0.95, -0.12 + Math.abs(x) * 0.25]);
      pen.form(who.suit, (c) => {
        c.moveTo(0, -0.13);
        c.bezierCurveTo(0.0, -0.25, 0.12, -0.26, 0.19, -0.16);
        c.bezierCurveTo(0.12, -0.18, 0.06, -0.16, 0.03, -0.12);
        c.closePath();
      }, RIM);
    });
  },
};

const queen: Puppet = {
  size: 0.98,
  strings: (pose) => {
    const { arms } = limbsOf(pose);
    return [
      { at: [-0.1, -0.93], bar: -0.24 },
      { at: [0.1, -0.93], bar: 0.24 },
      { at: arms[0].end, bar: -0.96 },
      { at: arms[1].end, bar: 0.96 },
      { at: [-0.2, -0.2 - pose.knees[0] * 0.03], bar: -0.9, cross: true },
      { at: [0.2, -0.2 - pose.knees[1] * 0.03], bar: 0.9, cross: true },
    ];
  },
  draw: (pen, who, pose) => {
    const { look } = pen;
    for (const side of [-1, 1]) {
      piece(pen, light(look, look.wood, 0.3), [side * 0.07, -0.13], 0.03, [side * 0.075, 0.0], 0.026);
      pen.box(who.second, side * 0.08 - 0.05, -0.02, 0.1, 0.045, [0.03, 0.03, 0.008, 0.008], RIM);
    }
    // Skirt of three wooden rings
    const swing = (pose.knees[1] - pose.knees[0]) * 0.03;
    const rings: readonly (readonly [number, number, number, number, string])[] = [
      [-0.21, -0.07, 0.235, 0.27, who.suit],
      [-0.33, -0.215, 0.17, 0.225, who.second],
      [-0.44, -0.335, 0.095, 0.162, who.suit],
    ];
    for (const [k, [top, low, a, b, color]] of rings.entries()) {
      const [s, t] = [swing * (2 - k) * 0.5, swing * (3 - k) * 0.6];
      pen.form(color, (c) => {
        c.moveTo(s - a, top);
        c.lineTo(t - b, low);
        c.quadraticCurveTo(t, low + 0.04, t + b, low);
        c.lineTo(s + a, top);
        c.closePath();
      }, RIM);
      const dots = 5 - k;
      for (let n = 0; n < dots; n++) {
        const u = ((n + 0.5) / dots - 0.5) * 1.7;
        pen.disc(contrastingColor(color, [look.gold, look.pale, look.ink], 1.4), mix(s, t, 0.6) + u * mix(a, b, 0.6), mix(top, low, 0.62) + 0.014, 0.018);
      }
      if (k !== 1) chip(pen, t + b * (who.wear - 0.5) * 1.2, low - 0.02, 0.024, who.wear * 6 + k);
    }
    neck(pen, who.face);
    drawTrunk(pen, who.suit, who.suit, who.wear);
    pen.facet(who.trim, [-0.045, -0.74], [0.045, -0.74], [0, -0.5]);
    for (const y of [-0.68, -0.62, -0.56]) pen.disc(who.second, 0, y, 0.011);
    drawArms(pen, pose, who.suit, light(look, look.wood, 0.35), who.face, [
      undefined,
      // Sceptre
      (p) => {
        p.line(deep(look, look.gold, 0.74), 0.046, [0, 0.12], [0.02, -0.2]);
        p.line(look.gold, 0.026, [0, 0.12], [0.02, -0.2]);
        p.ball(who.second, 0.023, -0.225, 0.04, 0.04, 0, RIM);
        p.disc(look.pale, 0.012, -0.238, 0.011);
      },
    ]);
    // Standing collar
    pen.form(light(look, who.second, 0.6), (c) => {
      c.moveTo(-0.045, -0.72);
      c.quadraticCurveTo(-0.17, -0.74, -0.175, -0.86);
      c.quadraticCurveTo(-0.09, -0.8, 0, -0.775);
      c.quadraticCurveTo(0.09, -0.8, 0.175, -0.86);
      c.quadraticCurveTo(0.17, -0.74, 0.045, -0.72);
      c.closePath();
    }, RIM);
    nodded(pen, pose, () => {
      for (const side of [-1, 1]) pen.ball(who.hair, side * 0.115, 0.01, 0.052, 0.075, 0, RIM);
      drawFace(pen, who, withAlpha(who.suit, 0.6));
      pen.form(who.hair, (c) => {
        c.moveTo(-0.122, -0.01);
        c.bezierCurveTo(-0.14, -0.17, 0.14, -0.17, 0.122, -0.01);
        c.quadraticCurveTo(0.09, -0.075, 0, -0.082);
        c.quadraticCurveTo(-0.09, -0.075, -0.122, -0.01);
      }, RIM);
      pen.poly(look.gold, [[-0.1, -0.1], [-0.125, -0.225], [-0.058, -0.165], [0, -0.25], [0.058, -0.165], [0.125, -0.225], [0.1, -0.1]], RIM);
      for (const x of [-0.06, 0, 0.06]) pen.disc(who.suit, x, -0.125, 0.014);
    });
  },
};

const clown: Puppet = {
  size: 1,
  strings: human,
  draw: (pen, who, pose) => {
    const { look } = pen;
    drawLegs(pen, pose, who.suit, who.second, who.trim, 0.062);
    neck(pen, who.face);
    drawTrunk(pen, who.second, who.suit, who.wear);
    pen.facet(who.suit, [0, -0.755], [0.113, -0.735], [0.12, -0.6], [0.085, -0.432], [0, -0.432]);
    for (const y of [-0.66, -0.58, -0.5]) pen.ball(who.trim, 0, y, 0.024, 0.024, 0, 0.012);
    drawArms(pen, pose, who.suit, who.second, look.pale, [
      // Balloon on a stick
      (p) => {
        p.line(deep(look, look.wood, 0.3), 0.014, [0, 0.05], [0.03, -0.22]);
        p.ball(who.trim, 0.04, -0.31, 0.085, 0.1, 0.1, RIM);
        p.disc(light(look, who.trim, 0.65), 0.015, -0.345, 0.02, 0.028, 0.4);
      },
    ], 0.05);
    // Ruff cut from wood
    pen.form(look.pale, (c) => {
      for (let i = 0; i <= 20; i++) c.lineTo(Math.cos((i / 20) * TAU) * (i % 2 ? 0.17 : 0.14), -0.755 + Math.sin((i / 20) * TAU) * (i % 2 ? 0.055 : 0.043));
      c.closePath();
    }, RIM);
    nodded(pen, pose, () => {
      for (const side of [-1, 1]) for (const [x, y] of [[0.115, -0.02], [0.135, 0.03], [0.11, 0.065]]) pen.ball(who.hair, side * x, y, 0.044, 0.04, 0, RIM);
      drawFace(pen, who, withAlpha(who.trim, 0.6));
      pen.ball(who.trim, 0, 0.02, 0.032, 0.03, 0, RIM * 0.7);
      pen.poly(who.suit, [[-0.09, -0.085], [0.03, -0.3], [0.095, -0.075]], RIM);
      pen.ball(who.trim, 0.03, -0.3, 0.034, 0.034, 0, RIM);
      pen.disc(who.second, 0.0, -0.13, 0.02);
      pen.disc(who.second, 0.035, -0.19, 0.016);
    });
  },
};

const bones: Puppet = {
  size: 1,
  strings: human,
  draw: (pen, who, pose) => {
    const { look } = pen;
    const bone = light(look, look.pale, 0.2);
    const { arms, legs } = limbsOf(pose);
    const stick = (a: Dot, b: Dot) => {
      const [p, q] = [between(a, b, 0.15), between(b, a, 0.15)];
      const side = Math.atan2(q[1] - p[1], q[0] - p[0]) + Math.PI / 2;
      pen.form(bone, (c) => {
        for (const [x, y] of [p, q]) {
          for (const s of [-1, 1]) {
            const [cx, cy] = [x + Math.cos(side) * 0.017 * s, y + Math.sin(side) * 0.017 * s];
            c.moveTo(cx + 0.023, cy);
            c.arc(cx, cy, 0.023, 0, TAU);
          }
        }
        traceCapsule(c, p, 0.018, q, 0.018);
      }, RIM * 1.1);
    };
    for (const [i, { from, bend, end }] of legs.entries()) {
      const side = i ? 1 : -1;
      stick(from, bend);
      stick(bend, end);
      pen.box(who.second, end[0] - (side > 0 ? 0.04 : 0.09), end[1] + 0.008, 0.13, 0.05, [0.035, 0.035, 0.01, 0.01], RIM);
      pin(pen, bend);
      pin(pen, end, 0.013);
    }
    // Hips, spine and ribs
    pen.form(bone, (c) => {
      c.moveTo(-0.1, -0.415);
      c.quadraticCurveTo(0, -0.37, 0.1, -0.415);
      c.quadraticCurveTo(0.1, -0.33, 0.045, -0.325);
      c.quadraticCurveTo(0, -0.35, -0.045, -0.325);
      c.quadraticCurveTo(-0.1, -0.33, -0.1, -0.415);
    }, RIM);
    for (const y of [-0.45, -0.49]) pen.box(bone, -0.024, y - 0.018, 0.048, 0.032, 0.012, RIM * 0.8);
    for (const [k, y] of [-0.545, -0.605, -0.665, -0.72].entries()) pen.box(bone, -0.083 - k * 0.011, y - 0.02, 0.166 + k * 0.022, 0.038, 0.019, RIM);
    pen.line(deep(look, bone, 0.5), 0.012, [0, -0.735], [0, -0.53]);
    for (const [i, { from, bend, end }] of arms.entries()) {
      if (i === 1) {
        // Flower for somebody in the audience
        pen.line(single(pen, who), 0.014, [end[0], end[1] + 0.06], [end[0] + 0.03, end[1] - 0.14]);
        for (let k = 0; k < 5; k++) pen.ball(who.suit, end[0] + 0.033 + Math.cos((k / 5) * TAU) * 0.034, end[1] - 0.165 + Math.sin((k / 5) * TAU) * 0.034, 0.026, 0.026, 0, 0.012);
        pen.disc(look.gold, end[0] + 0.033, end[1] - 0.165, 0.021);
      }
      stick(from, bend);
      stick(bend, end);
      pen.ball(bone, ...end, 0.04, 0.036, 0, RIM);
      pin(pen, bend);
      pin(pen, from);
    }
    // Bow tie
    pen.poly(who.suit, [[0, -0.755], [-0.085, -0.79], [-0.085, -0.715]], RIM);
    pen.poly(who.suit, [[0, -0.755], [0.085, -0.79], [0.085, -0.715]], RIM);
    pen.disc(who.trim, 0, -0.754, 0.02);
    nodded(pen, pose, () => {
      pen.form(bone, (c) => {
        c.moveTo(-0.065, 0.115);
        c.quadraticCurveTo(-0.075, 0.075, -0.105, 0.055);
        c.bezierCurveTo(-0.155, -0.15, 0.155, -0.15, 0.105, 0.055);
        c.quadraticCurveTo(0.075, 0.075, 0.065, 0.115);
        c.quadraticCurveTo(0, 0.135, -0.065, 0.115);
      }, RIM);
      for (const side of [-1, 1]) {
        pen.disc(look.ink, side * 0.046, -0.01, 0.032, 0.036);
        pen.disc(look.pale, side * 0.04, -0.022, 0.011);
      }
      pen.facet(look.ink, [0, 0.026], [0.013, 0.05], [-0.013, 0.05]);
      pen.curve(look.ink, 0.011, [-0.055, 0.074], [-0.03, 0.098], [0.03, 0.098], [0.055, 0.074]);
      for (const x of [-0.026, 0, 0.026]) pen.line(look.ink, 0.007, [x, 0.08], [x, 0.104]);
      // Straw hat
      pen.box(who.second, -0.075, -0.17, 0.15, 0.08, [0.012, 0.012, 0, 0], RIM);
      pen.flat(who.trim, -0.075, -0.112, 0.15, 0.024);
      pen.ball(who.second, 0, -0.088, 0.13, 0.021, 0, RIM);
    });
  },
};

const single = ({ look }: Pen, who: Maker) => contrastingColor(look.wood, [nearestHue(look.brights, 130), who.second, look.ink], 1.3);

const horse: Puppet = {
  size: 1,
  strings: (pose) => [
    { at: [0.3, -0.93 + pose.nod * 0.03], bar: 0.75 },
    { at: [0.47, -0.74 + pose.nod * 0.03], bar: 1 },
    { at: [0.0, -0.61], bar: 0 },
    { at: [-0.25, -0.56], bar: -0.85 },
    { at: horseKnee(0.2, pose.knees[1]), bar: 0.9, cross: true },
    { at: horseKnee(-0.2, pose.knees[0]), bar: -0.9, cross: true },
  ],
  draw: (pen, who, pose) => {
    const { ctx, look } = pen;
    const coat = who.face;
    // Far legs, then the tail and body, then near legs
    const leg = (x: number, up: number, color: string) => {
      const knee = horseKnee(x, up);
      const hoof: Dot = [knee[0] - 0.02 - up * 0.05, knee[1] + 0.175];
      pen.poly(deep(look, look.wood, 0.55), [[hoof[0] - 0.032, hoof[1] - 0.01], [hoof[0] + 0.032, hoof[1] - 0.01], [hoof[0] + 0.045, hoof[1] + 0.045], [hoof[0] - 0.045, hoof[1] + 0.045]], RIM);
      piece(pen, color, knee, 0.036, hoof, 0.028);
      piece(pen, color, [x, -0.42], 0.055, knee, 0.038, x > 0 ? 0.4 : 0);
      pin(pen, knee);
    };
    leg(-0.13, pose.knees[1] * 0.7, deep(look, coat, 0.22));
    leg(0.13, pose.knees[0] * 0.7, deep(look, coat, 0.22));
    // Tail of yarn
    for (const k of [-1, 0, 1]) {
      const sway = (pose.hands[0] - 0.5) * 0.14;
      pen.curve(deep(look, who.second, 0.74), 0.052, [-0.27, -0.55], [-0.4, -0.6 + k * 0.02], [-0.42 + k * 0.03, -0.4], [-0.38 + k * 0.045 + sway, -0.2 + Math.abs(k) * 0.03]);
    }
    for (const k of [-1, 0, 1]) {
      const sway = (pose.hands[0] - 0.5) * 0.14;
      pen.curve(who.second, 0.032, [-0.27, -0.55], [-0.4, -0.6 + k * 0.02], [-0.42 + k * 0.03, -0.4], [-0.38 + k * 0.045 + sway, -0.2 + Math.abs(k) * 0.03]);
    }
    // Two barrels with a gap
    pen.form(coat, (c) => c.ellipse(-0.14, -0.49, 0.165, 0.118, 0, 0, TAU), RIM);
    grain(pen, coat, [-0.28, -0.47], [0.0, -0.47], 0.08, 3);
    pen.form(coat, (c) => c.ellipse(0.13, -0.5, 0.15, 0.122, 0, 0, TAU), RIM);
    grain(pen, coat, [0.0, -0.48], [0.26, -0.48], 0.08, 3);
    chip(pen, -0.2, -0.42, 0.026, who.wear * 7);
    // Saddle cloth
    pen.form(who.suit, (c) => {
      c.moveTo(-0.11, -0.6);
      c.quadraticCurveTo(0, -0.64, 0.11, -0.6);
      c.lineTo(0.135, -0.42);
      c.quadraticCurveTo(0, -0.38, -0.135, -0.42);
      c.closePath();
    }, RIM);
    pen.curve(who.trim, 0.02, [-0.115, -0.445], [-0.04, -0.415], [0.04, -0.415], [0.115, -0.445]);
    for (let k = 0; k < 6; k++) pen.disc(who.trim, Math.cos((k / 6) * TAU) * 0.036, -0.525 + Math.sin((k / 6) * TAU) * 0.036, 0.018);
    pen.disc(who.second, 0, -0.525, 0.02);
    leg(-0.2, pose.knees[0], coat);
    leg(0.2, pose.knees[1], coat);
    pin(pen, [-0.2, -0.43], 0.022);
    pin(pen, [0.2, -0.43], 0.022);
    // Neck and head
    ctx.save();
    ctx.translate(0, pose.nod * 0.03);
    for (let k = 0; k < 6; k++) {
      const [x, y] = [0.165 + k * 0.017, -0.62 - k * 0.055];
      pen.ball(who.second, x, y, 0.05, 0.035, -0.6, RIM);
    }
    piece(pen, coat, [0.19, -0.54], 0.075, [0.3, -0.85], 0.062, 0.45);
    pen.form(coat, (c) => {
      c.moveTo(0.225, -0.9);
      c.quadraticCurveTo(0.3, -0.955, 0.375, -0.87);
      c.lineTo(0.485, -0.755);
      c.quadraticCurveTo(0.52, -0.69, 0.455, -0.665);
      c.quadraticCurveTo(0.41, -0.66, 0.385, -0.695);
      c.lineTo(0.295, -0.745);
      c.quadraticCurveTo(0.215, -0.79, 0.225, -0.9);
    }, RIM);
    pen.form(coat, (c) => {
      c.moveTo(0.255, -0.91);
      c.quadraticCurveTo(0.24, -0.98, 0.28, -1.0);
      c.quadraticCurveTo(0.315, -0.96, 0.305, -0.915);
      c.closePath();
    }, RIM);
    pen.ball(look.pale, 0.345, -0.832, 0.026, 0.028, 0, 0.01);
    pen.disc(look.ink, 0.351, -0.828, 0.015, 0.017);
    pen.disc(look.ink, 0.472, -0.718, 0.01);
    pen.line(deep(look, coat, 0.7), 0.01, [0.4, -0.695], [0.45, -0.692]);
    for (const [a, b] of [[[0.295, -0.75], [0.385, -0.87]], [[0.4, -0.69], [0.455, -0.785]], [[0.335, -0.79], [0.42, -0.735]]] as const) pen.line(who.suit, 0.018, a, b);
    pin(pen, [0.285, -0.83], 0.02);
    ctx.restore();
  },
};

function horseKnee(x: number, up: number): Dot {
  const turn = 0.05 + up * 1.2;
  return [x + Math.sin(turn) * 0.19, -0.42 + Math.cos(turn) * 0.19];
}

const CROC_BODY: readonly (readonly [number, number, number, number])[] = [[-0.56, -0.24, 0.07, 0.035], [-0.42, -0.29, 0.085, 0.06], [-0.26, -0.33, 0.095, 0.085], [-0.07, -0.355, 0.11, 0.108], [0.14, -0.36, 0.115, 0.112]];

const crocodile: Puppet = {
  size: 1,
  strings: (pose) => [
    { at: [0.55, -0.56 - pose.hands[1] * 0.08], bar: 1 },
    { at: [0.28, -0.49], bar: 0.45 },
    { at: [0.0, -0.46], bar: -0.9, cross: true },
    { at: [-0.26, -0.41], bar: -0.4 },
    { at: [-0.55, -0.27 - pose.hands[0] * 0.12], bar: -1 },
  ],
  draw: (pen, who, pose) => {
    const { ctx, look } = pen;
    const skin = who.suit;
    const belly = light(look, who.suit, 0.55);
    for (const [k, x] of [-0.17, 0.2].entries()) {
      for (const far of [1, 0]) {
        const up = pose.knees[(k + far) % 2] * 0.5;
        const top: Dot = [x + far * 0.09, -0.3];
        const foot: Dot = [top[0] + Math.sin(up) * 0.13 - 0.01, top[1] + 0.12 + Math.cos(up) * 0.07];
        const color = far ? deep(look, skin, 0.28) : skin;
        pen.box(color, foot[0] - 0.035, foot[1] - 0.005, 0.12, 0.045, [0.02, 0.03, 0.01, 0.01], RIM);
        piece(pen, color, top, 0.045, foot, 0.032);
        pin(pen, [foot[0], foot[1] - 0.012], 0.013);
      }
    }
    for (const [k, [x, y, rx, ry]] of CROC_BODY.entries()) {
      const lift = Math.max(0, (2.4 - k) / 2.4) * pose.hands[0] * 0.12;
      for (const dx of k === 0 ? [0] : [-0.45, 0.35]) pen.poly(who.second, [[x + dx * rx - 0.04, y - lift - ry * 0.75], [x + dx * rx, y - lift - ry - 0.05], [x + dx * rx + 0.04, y - lift - ry * 0.75]], RIM * 0.8);
      pen.form(skin, (c) => c.ellipse(x, y - lift, rx, ry, k < 3 ? -0.2 : 0, 0, TAU), RIM);
      ctx.fillStyle = belly;
      ctx.beginPath();
      ctx.ellipse(x, y - lift, rx * 0.88, ry * 0.86, k < 3 ? -0.2 : 0, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.fill();
      grain(pen, skin, [x - rx * 0.7, y - lift - ry * 0.25], [x + rx * 0.7, y - lift - ry * 0.25], ry * 0.6, 2);
      if (k === 3) chip(pen, x - 0.03 + who.wear * 0.06, y - 0.04, 0.026, who.wear * 9);
      if (k > 0) pin(pen, [x - rx * 1.02, y - lift + 0.004], 0.017);
    }
    // Head with open jaws
    const open = pose.hands[1];
    pen.form(deep(look, skin, 0.12), (c) => {
      c.moveTo(0.25, -0.34);
      c.lineTo(0.56, -0.335);
      c.quadraticCurveTo(0.6, -0.31, 0.56, -0.285);
      c.lineTo(0.3, -0.265);
      c.quadraticCurveTo(0.24, -0.28, 0.25, -0.34);
    }, RIM);
    for (let k = 0; k < 5; k++) pen.poly(look.pale, [[0.35 + k * 0.045, -0.338], [0.372 + k * 0.045, -0.375], [0.394 + k * 0.045, -0.338]], 0.01);
    ctx.save();
    ctx.translate(0.27, -0.38);
    ctx.rotate(-0.14 - open * 0.22);
    for (let k = 0; k < 5; k++) pen.poly(look.pale, [[0.08 + k * 0.045, 0.0], [0.102 + k * 0.045, 0.036], [0.124 + k * 0.045, 0.0]], 0.01);
    pen.form(skin, (c) => {
      c.moveTo(-0.06, 0.03);
      c.quadraticCurveTo(-0.09, -0.12, 0.01, -0.12);
      c.quadraticCurveTo(0.07, -0.115, 0.1, -0.07);
      c.lineTo(0.27, -0.06);
      c.quadraticCurveTo(0.32, -0.085, 0.335, -0.04);
      c.quadraticCurveTo(0.34, 0.01, 0.29, 0.012);
      c.closePath();
    }, RIM);
    pen.disc(look.ink, 0.305, -0.045, 0.01);
    pen.ball(look.pale, 0.012, -0.115, 0.04, 0.042, 0, RIM * 0.8);
    pen.disc(look.ink, 0.024, -0.112, 0.02, 0.023);
    pin(pen, [-0.02, -0.005], 0.022);
    ctx.restore();
    // Bow
    pen.poly(who.trim, [[0.205, -0.27], [0.14, -0.31], [0.14, -0.22]], RIM * 0.8);
    pen.poly(who.trim, [[0.205, -0.27], [0.27, -0.31], [0.27, -0.22]], RIM * 0.8);
    pen.disc(who.second, 0.205, -0.268, 0.018);
  },
};

// ── Painted scenery, one unit tall, cut from thin wood. The floor is at y = 0. ──

type Flat = (pen: Pen, color: string, second: string) => void;

/** The cut edge shows at the right and below */
function cutout(pen: Pen, color: string, trace: (ctx: Ctx) => void) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(0.028, 0.008);
  pen.form(deep(look, look.wood, 0.25), trace, 0.026);
  ctx.restore();
  pen.form(color, trace, 0.022);
}

const FLATS: readonly Flat[] = [
  // Tree with rows of painted leaves
  (pen, color, second) => {
    const { look } = pen;
    cutout(pen, look.wood, (c) => {
      c.moveTo(-0.06, -0.36);
      c.lineTo(-0.11, 0);
      c.lineTo(0.11, 0);
      c.lineTo(0.06, -0.36);
    });
    cutout(pen, color, (c) => traceBlob(c, [[-0.32, -0.42], [-0.36, -0.62], [-0.24, -0.86], [0, -1], [0.24, -0.86], [0.36, -0.62], [0.32, -0.42], [0, -0.33]]));
    for (const [row, count] of [[0, 2], [1, 3], [2, 4], [3, 3]] as const) for (let k = 0; k < count; k++) pen.arc(second, 0.03, (k - (count - 1) / 2) * 0.15, -0.86 + row * 0.14, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
    chip(pen, 0.2, -0.46, 0.03, 2);
  },
  // Castle
  (pen, color, second) => {
    const { look } = pen;
    for (const [x, h] of [[-0.3, 0.6], [0.3, 0.66]]) {
      cutout(pen, color, (c) => c.rect(x - 0.12, -h, 0.24, h));
      cutout(pen, second, (c) => {
        c.moveTo(x - 0.16, -h);
        c.lineTo(x, -h - 0.27);
        c.lineTo(x + 0.16, -h);
        c.closePath();
      });
      pen.flat(look.ink, x - 0.03, -h + 0.13, 0.06, 0.12, [0.03, 0.03, 0, 0]);
    }
    cutout(pen, light(look, color, 0.25), (c) => {
      c.moveTo(-0.24, 0);
      for (let k = 0; k < 4; k++) for (const [dx, dy] of [[0, -0.46], [0.08, -0.46], [0.08, -0.4], [0.133, -0.4]]) c.lineTo(-0.24 + k * 0.133 + dx * 0.98, dy);
      c.lineTo(0.24, -0.4);
      c.lineTo(0.24, 0);
      c.closePath();
    });
    pen.flat(look.ink, -0.08, -0.22, 0.16, 0.22, [0.08, 0.08, 0, 0]);
    for (const [x, y] of [[-0.16, -0.3], [0.12, -0.32], [0.16, -0.14], [-0.17, -0.12]]) pen.line(deep(look, color, 0.35), 0.016, [x - 0.03, y], [x + 0.03, y]);
  },
  // Hill with a house
  (pen, color, second) => {
    const { look } = pen;
    cutout(pen, light(look, second, 0.3), (c) => c.rect(-0.06, -0.62, 0.22, 0.2));
    cutout(pen, second, (c) => {
      c.moveTo(-0.1, -0.61);
      c.lineTo(0.05, -0.79);
      c.lineTo(0.2, -0.61);
      c.closePath();
    });
    pen.flat(look.ink, 0.02, -0.56, 0.06, 0.07);
    cutout(pen, color, (c) => {
      c.moveTo(-0.62, 0);
      c.bezierCurveTo(-0.4, -0.5, -0.1, -0.55, 0.14, -0.46);
      c.bezierCurveTo(0.36, -0.4, 0.5, -0.2, 0.62, 0);
      c.closePath();
    });
    for (const [k, y] of [-0.34, -0.22, -0.1].entries()) pen.curve(light(look, color, 0.4), 0.03, [-0.3 - k * 0.1, y + 0.06], [-0.1, y - 0.06], [0.14, y - 0.06], [0.3 + k * 0.1, y + 0.05]);
  },
  // Sea in three boards
  (pen, color, second) => {
    const { look } = pen;
    for (const [k, y] of [-0.44, -0.27, -0.1].entries()) {
      const tint = k === 1 ? second : lerpColor(color, look.pale, k === 0 ? 0.3 : 0);
      cutout(pen, tint, (c) => {
        c.moveTo(-0.6, 0.0);
        for (let n = 0; n < 5; n++) {
          const x = -0.6 + n * 0.24 + (k % 2) * 0.05;
          c.quadraticCurveTo(x + 0.02, y - 0.16, x + 0.15, y - 0.13);
          c.quadraticCurveTo(x + 0.1, y - 0.03, x + 0.24, y);
        }
        c.lineTo(0.62, 0.0);
        c.closePath();
      });
    }
  },
];

/** Things that hang from strings of their own, middle at (0, 0) */
const SKIES: readonly Flat[] = [
  (pen, _color, second) => {
    const { look } = pen;
    cutout(pen, look.gold, (c) => {
      for (let i = 0; i < 24; i++) c.lineTo(Math.cos((i / 24) * TAU) * (i % 2 ? 0.32 : 0.5), Math.sin((i / 24) * TAU) * (i % 2 ? 0.32 : 0.5));
      c.closePath();
    });
    pen.disc(light(look, look.gold, 0.5), 0, 0, 0.24);
    pen.arc(second, 0.03, 0, 0, 0.16, 0, TAU);
  },
  (pen, color) => {
    cutout(pen, light(pen.look, color, 0.72), (c) => {
      c.arc(0, 0, 0.42, 0.32 * Math.PI, 1.68 * Math.PI);
      c.quadraticCurveTo(-0.16, 0, 0.225, 0.355);
      c.closePath();
    });
    pen.disc(withAlpha(color, 0.6), -0.26, 0.02, 0.05);
    pen.disc(withAlpha(color, 0.6), -0.14, 0.23, 0.036);
  },
  (pen, color) => {
    cutout(pen, light(pen.look, color, 0.8), (c) => traceBlob(c, [[-0.55, 0.12], [-0.42, -0.1], [-0.2, -0.12], [0, -0.3], [0.24, -0.16], [0.46, -0.12], [0.58, 0.1], [0.36, 0.2], [0, 0.18], [-0.38, 0.2]]));
    pen.curve(withAlpha(color, 0.7), 0.035, [-0.3, 0.06], [-0.2, -0.04], [-0.06, 0.0], [-0.02, 0.08]);
    pen.curve(withAlpha(color, 0.7), 0.035, [0.1, 0.06], [0.18, -0.04], [0.32, 0.0], [0.36, 0.08]);
  },
];

// scheme-mode: overlay — wooden puppets, handles and curtains hang before painted backcloths in tones of the background colour
export const marionetteStringStage: PatternGenerator = {
  name: 'marionette-string-stage',
  displayName: 'Marionette String Stage',
  description:
    'Wooden marionettes dance on small painted stages: a knight, a crocodile, a queen, a skeleton, a horse and a clown with pinned joints, wood grain and chipped paint, each on straight strings from a crossed handle in a hand above. Puppet show, theatre, toys.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const puppetSize = getParam(options, paramDefs, 'puppetSize');
    const cast = getParam(options, paramDefs, 'cast');
    const scenery = getParam(options, paramDefs, 'scenery');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const mono = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = mono ? [0.14, 0.6, 0.36].map((by) => lerpColor(ink, pale, night ? by * 0.75 + 0.25 : by)) : strong;
    const warm = hasWarmth(fgColors) && !mono;
    const look: Look = {
      bg,
      ink,
      pale,
      metal: lerpColor(ink, pale, 0.74),
      gold: mono ? lerpColor(ink, pale, 0.76) : nearestHue(brights, 45),
      wood: warm ? '#c98f56' : lerpColor(ink, pale, 0.64),
      brights,
    };
    const faces = warm ? ['#f0c79a', '#d9a06c', '#a8693f', '#e8b680'] : [0.9, 0.76, 0.84].map((by) => lerpColor(ink, pale, by));
    const skins = warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : [0.92, 0.72, 0.82].map((by) => lerpColor(ink, pale, by));
    const hairs = warm ? ['#3a2a24', '#8a4a2a', '#d9a24e', '#5a2f22'] : [0.08, 0.3, 0.2].map((by) => lerpColor(ink, pale, by));
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstPuppet, firstColour, order] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });
    const lineup = pick([[knight, horse, queen, crocodile, clown, bones], [queen, bones, crocodile, knight, horse, clown], [clown, crocodile, knight, bones, queen, horse]], order);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const thin = 1 / unit;
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(mirror ? -size : size, size);
      ctx.rotate(turn);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };
    const thread = Math.max(0.0032, 0.8 * thin);

    const rows = Math.ceil(halfY / ROW) + 1;
    for (let row = -rows; row <= rows; row++) {
      const middle = (row + (shiftY - 0.5) * 0.05) * ROW;
      if (middle - ROW * 0.6 > halfY || middle + ROW * 0.6 < -halfY) continue;
      const shift = (shiftX + mod(row, 2) * 0.5 + mod(row * 0.19, 1)) * STAGE;
      const first = Math.floor((-halfX - shift) / STAGE) - 1;
      const last = Math.ceil((halfX - shift) / STAGE) + 1;
      const [top, floor, front] = [middle + PELMET, middle + FLOOR, middle + FRONT];

      for (let s = first; s <= last; s++) {
        const left = s * STAGE + shift;
        if (left > halfX || left + STAGE < -halfX) continue;
        const dyeIndex = Math.floor(firstColour * 11) + s * 2 + row;
        const dye = brights[mod(dyeIndex, brights.length)];
        // ── Backcloth in three brushed bands
        const cloth = (by: number) => lerpColor(bg, dye, night ? by * 0.8 : by);
        ctx.fillStyle = cloth(0.3);
        ctx.fillRect(left, top - 0.1, STAGE + thin, ROW);
        const [wave, slope] = rolls(place(1, row, s), 2);
        for (const [k, y] of [0.27, 0.52].entries()) {
          ctx.fillStyle = cloth([0.2, 0.11][k]);
          ctx.beginPath();
          ctx.moveTo(left, front);
          for (let n = 0; n <= 24; n++) {
            const u = n / 24;
            ctx.lineTo(left + u * STAGE + (n === 24 ? thin : 0), top + y * 0.92 + Math.sin(u * TAU * (1.5 + k * 0.5) + wave * TAU + k * 2) * 0.022 + (slope - 0.5) * 0.06 * Math.sin(u * Math.PI));
          }
          ctx.lineTo(left + STAGE + thin, front);
          ctx.fill();
        }
        // ── Floor boards run toward the viewer
        ctx.fillStyle = lerpColor(lerpColor(look.wood, bg, 0.3), ink, night ? 0.3 : 0.02);
        ctx.fillRect(left, floor - 0.075, STAGE + thin, front - floor + 0.08);
        ctx.fillStyle = withAlpha(ink, night ? 0.5 : 0.3);
        ctx.fillRect(left, floor - 0.078, STAGE + thin, 0.006);
        ctx.strokeStyle = withAlpha(ink, night ? 0.45 : 0.26);
        ctx.lineWidth = thread;
        ctx.beginPath();
        for (let n = 1; n < 17; n++) {
          const u = n / 17;
          ctx.moveTo(left + STAGE * (0.5 + (u - 0.5) * 0.93), floor - 0.074);
          ctx.lineTo(left + u * STAGE, front);
        }
        ctx.stroke();

        // ── Flats at the back and things in the sky
        for (let k = 0; k <= CAST; k++) {
          const [chance, kind, tint, dx, sky, skyKind, skyX, skyY] = rolls(place(2, row, s, k), 8);
          const x = left + DRAPE / 2 + (k + (dx - 0.5) * 0.3) * SLOT;
          const color = pick(withoutColor(brights, dye), tint);
          const second = contrastingColor(color, [pick(withoutColor(brights, color), sky), pale, ink], 1.35);
          if (chance < scenery && visible(x, middle, 0.6)) {
            const size = [0.34, 0.33, 0.3, 0.27][Math.floor(kind * 4)];
            boxed(x, floor - 0.048, size, (dx - 0.5) * 0.05, false, (pen) => FLATS[Math.floor(kind * 4)](pen, lerpColor(color, cloth(0.2), 0.2), lerpColor(second, cloth(0.2), 0.15)));
          }
          if (sky < scenery * 0.72 && visible(x, middle - 0.2, 0.4)) {
            const [px, py] = [x + (skyX - 0.5) * 0.12, top + 0.13 + skyY * 0.15];
            ctx.strokeStyle = withAlpha(ink, night ? 0.7 : 0.5);
            ctx.lineWidth = thread;
            ctx.beginPath();
            for (const side of [-0.025, 0.025]) {
              ctx.moveTo(px + side, top);
              ctx.lineTo(px + side, py);
            }
            ctx.stroke();
            boxed(px, py, 0.14, (skyX - 0.5) * 0.3, false, (pen) => SKIES[Math.floor(skyKind * SKIES.length)](pen, dye, second));
          }
        }
      }

      // ── Puppets, their strings, the handles and the hands
      for (let s = first; s <= last; s++) {
        const left = s * STAGE + shift;
        for (let k = 0; k < CAST; k++) {
          const at = left + DRAPE / 2 + (k + 0.5) * SLOT;
          if (!visible(at, middle, 0.7)) continue;
          const [dx, jump, tilt, a, b, c, d, nod] = rolls(place(3, row, s, k), 8);
          const [mirrorRoll, suitRoll, secondRoll, faceRoll, hairRoll, wear, skinRoll, sleeveRoll] = rolls(place(4, row, s, k), 8);
          const puppet = lineup[mod(Math.floor(firstPuppet * 6) + mod(s * CAST + k + row * 2 + Math.floor(row / 3), cast), lineup.length)];
          const x = at + (dx - 0.5) * 0.05;
          const mirror = mirrorRoll < 0.5;
          const flip = mirror ? -1 : 1;
          const size = TALL * puppetSize * puppet.size;
          const base = floor + 0.02 - jump * jump * 0.05;
          // A lowered end of the handle lets the limbs on its side sink.
          const lean = (tilt - 0.5) * 0.5;
          const pose: Pose = {
            hands: [Math.min(1, 0.3 + a * 0.55 + lean * 0.6), Math.min(1, 0.3 + b * 0.55 - lean * 0.6)],
            knees: [Math.max(0, c * 0.9 + lean * 0.5 - 0.15), Math.max(0, d * 0.9 - lean * 0.5 - 0.15)],
            nod: (nod - 0.5) * 2,
          };
          const suit = brights[mod(Math.floor(suitRoll * 17) + k, brights.length)];
          const face = pick(faces, faceRoll);
          const second = contrastingColor(suit, [pick(withoutColor(brights, suit), secondRoll), pale, ink], 1.35);
          const who: Maker = {
            suit,
            second,
            trim: contrastingColor(suit, [look.gold, pale, ink], 1.45),
            face,
            hair: contrastingColor(face, [pick(hairs, hairRoll), ink, pale], 1.3),
            wear,
          };
          ctx.fillStyle = withAlpha(ink, night ? 0.42 : 0.24);
          ctx.beginPath();
          ctx.ellipse(x + 0.012, floor + 0.024, size * 0.38, 0.016, 0, 0, TAU);
          ctx.fill();
          boxed(x, base, size, 0, mirror, (pen) => puppet.draw(pen, who, pose));

          // The handle: two crossed bars, the second one turned into the picture
          const bar: Dot = [x + (dx - 0.5) * 0.03, middle + BAR + jump * -0.012];
          const reach = 0.135 * (0.7 + puppetSize * 0.3);
          const turn = lean * 0.7 * flip;
          const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
          const holds = ({ bar: u, cross }: String): Dot => {
            const [hx, hy] = cross ? [u * flip * reach * 0.62, u * flip * reach * 0.24] : [u * flip * reach, 0];
            return [bar[0] + hx * cos - hy * sin, bar[1] + hx * sin + hy * cos];
          };
          const strings = puppet.strings(pose);
          for (const string of strings) {
            const [px, py] = [x + string.at[0] * size * flip, base + string.at[1] * size];
            const [hx, hy] = holds(string);
            for (const [wide, color] of [[thread * 2.1, withAlpha(ink, night ? 0.75 : 0.5)], [thread, night ? pale : lerpColor(ink, pale, 0.12)]] as const) {
              ctx.strokeStyle = color;
              ctx.lineWidth = wide;
              ctx.beginPath();
              ctx.moveTo(hx, hy);
              ctx.lineTo(px, py);
              ctx.stroke();
            }
            ctx.fillStyle = look.gold;
            ctx.beginPath();
            ctx.arc(px, py, Math.max(0.0055, thin), 0, TAU);
            ctx.fill();
          }
          const beam = (from: Dot, to: Dot, wide: number) => {
            ctx.lineCap = 'round';
            for (const [w, color] of [[wide + 0.009, deep(look, look.wood, 0.76)], [wide, look.wood], [wide * 0.25, light(look, look.wood, 0.45)]] as const) {
              ctx.strokeStyle = color;
              ctx.lineWidth = w;
              ctx.beginPath();
              ctx.moveTo(...from);
              ctx.lineTo(...to);
              ctx.stroke();
            }
          };
          beam(holds({ at: [0, 0], bar: -1.05, cross: true }), holds({ at: [0, 0], bar: 1.05, cross: true }), 0.015);
          beam(holds({ at: [0, 0], bar: -1.06 }), holds({ at: [0, 0], bar: 1.06 }), 0.019);
          for (const string of strings) {
            const [hx, hy] = holds(string);
            ctx.fillStyle = look.metal;
            ctx.beginPath();
            ctx.arc(hx, hy, 0.0065, 0, TAU);
            ctx.fill();
          }
          const sleeve = contrastingColor(cloth0(bg, dyeOf(brights, firstColour, s, row), night), [pick(brights, sleeveRoll), ink, pale], 1.4);
          boxed(...bar, 0.2, turn * 0.7, sleeveRoll < 0.5, (pen) => {
            const skin = pick(skins, skinRoll);
            pen.poly(sleeve, [[-0.17, -0.9], [0.17, -0.9], [0.15, -0.36], [-0.15, -0.36]], 0.045);
            pen.box(contrastingColor(sleeve, [pale, look.gold, ink], 1.4), -0.17, -0.42, 0.34, 0.11, 0.03, 0.045);
            pen.form(skin, (c2) => {
              c2.moveTo(-0.12, -0.32);
              c2.lineTo(0.12, -0.32);
              c2.quadraticCurveTo(0.2, -0.2, 0.19, -0.04);
              c2.lineTo(-0.19, -0.04);
              c2.quadraticCurveTo(-0.2, -0.2, -0.12, -0.32);
            }, 0.045);
            pen.form(skin, (c2) => traceCapsule(c2, [-0.18, -0.15], 0.05, [-0.26, 0.05], 0.045), 0.045);
            for (const fx of [-0.135, -0.045, 0.045, 0.135]) pen.form(skin, (c2) => traceCapsule(c2, [fx, -0.09], 0.047, [fx * 0.96, 0.075 - Math.abs(fx) * 0.12], 0.042), 0.036);
          });
        }
      }

      // ── Curtains between two stages
      for (let s = first; s <= last + 1; s++) {
        const x = s * STAGE + shift;
        if (!visible(x, middle, 0.75)) continue;
        const drape = contrastingColor(cloth0(bg, dyeOf(brights, firstColour, s, row), night), [brights[mod(Math.floor(firstColour * 11) + row + s + 1, brights.length)], pale, ink], 1.4);
        for (const side of [-1, 1]) {
          const trace = (out: number, tie: number) => {
            ctx.beginPath();
            ctx.moveTo(x, top - 0.02);
            ctx.lineTo(x + side * out, top - 0.02);
            ctx.quadraticCurveTo(x + side * out * 0.95, top + 0.3, x + side * tie, top + 0.5);
            ctx.quadraticCurveTo(x + side * out * 0.72, top + 0.62, x + side * out * 0.7, front - 0.012);
            ctx.lineTo(x, front - 0.012);
            ctx.closePath();
          };
          trace(0.158, 0.052);
          ctx.fillStyle = deep(look, drape, 0.72);
          ctx.fill();
          for (const [out, tie, tone] of [[0.152, 0.046, 0.0], [0.118, 0.036, 0.25], [0.092, 0.03, 0.04], [0.058, 0.02, 0.28], [0.034, 0.012, 0.08]] as const) {
            trace(out, tie);
            ctx.fillStyle = deep(look, drape, tone);
            ctx.fill();
          }
        }
        boxed(x, top + 0.5, 0.13, 0, false, (pen) => {
          pen.box(look.gold, -0.42, -0.09, 0.84, 0.18, 0.09, 0.06);
          for (const side of [-1, 1]) {
            pen.line(deep(look, look.gold, 0.7), 0.1, [side * 0.3, 0.06], [side * 0.34, 0.3]);
            pen.line(look.gold, 0.05, [side * 0.3, 0.06], [side * 0.34, 0.3]);
            pen.poly(look.gold, [[side * 0.34 - 0.07, 0.3], [side * 0.34 + 0.07, 0.3], [side * 0.34 + 0.1, 0.55], [side * 0.34 - 0.1, 0.55]], 0.05);
          }
        });
      }

      // ── Carved board above the hands and painted board below the floor
      const panel = brights[mod(Math.floor(firstColour * 11) + row * 2 + 1, brights.length)];
      const motif = contrastingColor(panel, [look.gold, pale, ink], 1.4);
      const arch = SLOT / 2;
      const head = middle - ROW / 2;
      const carve = (drop: number) => {
        ctx.beginPath();
        ctx.moveTo(-halfX - 1, head);
        const start = Math.floor((-halfX - shift) / arch) - 1;
        const end = Math.ceil((halfX - shift) / arch) + 1;
        for (let n = start; n <= end; n++) {
          const x = n * arch + shift;
          ctx.lineTo(x, top + drop - 0.012);
          ctx.bezierCurveTo(x + arch * 0.1, top + drop + 0.03, x + arch * 0.3, top + drop + 0.03, x + arch * 0.38, top + drop);
          ctx.quadraticCurveTo(x + arch * 0.5, top + drop - 0.026, x + arch * 0.62, top + drop);
          ctx.bezierCurveTo(x + arch * 0.7, top + drop + 0.03, x + arch * 0.9, top + drop + 0.03, x + arch, top + drop - 0.012);
        }
        ctx.lineTo(halfX + 1, head);
        ctx.closePath();
      };
      ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.22);
      carve(0.03);
      ctx.fill();
      ctx.fillStyle = deep(look, panel, 0.72);
      carve(0.004);
      ctx.fill();
      ctx.fillStyle = motif;
      carve(-0.002);
      ctx.fill();
      ctx.fillStyle = panel;
      carve(-0.014);
      ctx.fill();
      ctx.fillStyle = deep(look, panel, 0.72);
      ctx.fillRect(-halfX, front - 0.004, halfX * 2, ROW / 2 - FRONT + 0.012);
      ctx.fillStyle = light(look, panel, 0.4);
      ctx.fillRect(-halfX, front, halfX * 2, 0.012);
      ctx.fillStyle = panel;
      ctx.fillRect(-halfX, front + 0.01, halfX * 2, ROW / 2 - FRONT);
      const step = SLOT / 4;
      for (let n = Math.floor((-halfX - shift) / step) - 1; n * step + shift < halfX + step; n++) {
        const x = (n + 0.5) * step + shift;
        const [worn, wx] = rolls(place(5, row, n), 2);
        const low = front + 0.034;
        ctx.fillStyle = motif;
        ctx.beginPath();
        if (n % 2) {
          ctx.moveTo(x - 0.034, low);
          ctx.lineTo(x, low - 0.015);
          ctx.lineTo(x + 0.034, low);
          ctx.lineTo(x, low + 0.015);
        } else ctx.arc(x, low, 0.009, 0, TAU);
        ctx.fill();
        // Rosettes on the upper board
        if (n % 2) {
          const [rx, ry] = [x - step / 2 + arch / 2, head + 0.042];
          for (let k = 0; k < 6; k++) {
            ctx.beginPath();
            ctx.arc(rx + Math.cos((k / 6) * TAU) * 0.014, ry + Math.sin((k / 6) * TAU) * 0.014, 0.0085, 0, TAU);
            ctx.fill();
          }
        }
        if (worn < 0.34) boxed(x + (wx - 0.5) * step, worn < 0.17 ? head + 0.05 + wx * 0.02 : front + 0.03, 0.4, 0, false, (pen) => chip(pen, 0, 0, 0.03 + wx * 0.02, wx * 9));
      }
    }
    ctx.restore();
  },
};

const dyeOf = (brights: readonly string[], firstColour: number, s: number, row: number) => brights[mod(Math.floor(firstColour * 11) + s * 2 + row, brights.length)];
const cloth0 = (bg: string, dye: string, night: boolean) => lerpColor(bg, dye, night ? 0.24 : 0.3);
