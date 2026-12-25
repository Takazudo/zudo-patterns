import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boneSize', label: 'Bone Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'finds', label: 'Small Finds', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'strata', label: 'Strata (layers of rock)', min: 3, max: 9, step: 1, defaultValue: 6 },
  granularityParam({ min: 0.85 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const spot = (p: Dot, q: Dot, t: number): Dot => [mix(p[0], q[0], t), mix(p[1], q[1], t)];

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const polygon = (...points: readonly Dot[]): Trace => (ctx) => {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
};
const line = (...points: readonly Dot[]): Trace => (ctx) => points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
const disc = (x: number, y: number, r: number, ry = r): Trace => (ctx) => {
  ctx.moveTo(x + r, y);
  ctx.ellipse(x, y, r, ry, 0, 0, TAU);
};

/** A soft curve through a few points. */
function curve(points: readonly Dot[], steps = 10): Dot[] {
  const out: Dot[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const at = (k: 0 | 1) => 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t * t * t);
      out.push([at(0), at(1)]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

// ── Bones ───────────────────────────────────────────────────────────────────

/** Draws with the length of one animal as its unit, head on the left. */
interface Bones {
  ctx: Ctx;
  bone: string;
  /** Bones on the far side. */
  far: string;
  edge: string;
  /** Eye holes and gaps. */
  hole: string;
  /** Outline width. */
  hair: number;
  /** One pixel. */
  px: number;
}

function solid({ ctx, bone, edge, hair }: Bones, trace: Trace, color = bone) {
  ctx.beginPath();
  trace(ctx);
  ctx.strokeStyle = edge;
  ctx.lineWidth = hair * 2;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

function bone(b: Bones, from: Dot, to: Dot, w: number, color = b.bone) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const [ux, uy] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
  const at = (u: number, v: number): Dot => [from[0] + ux * u - uy * v, from[1] + uy * u + ux * v];
  const knob = w * 0.5;
  solid(
    b,
    (ctx) => {
      for (const [u, v] of [[knob * 0.7, -knob * 0.72], [knob * 0.7, knob * 0.72], [long - knob * 0.7, -knob * 0.72], [long - knob * 0.7, knob * 0.72]]) {
        const [x, y] = at(u, v);
        ctx.moveTo(x + knob, y);
        ctx.arc(x, y, knob, 0, TAU);
      }
      const [p, q, r, s] = [at(knob, -w * 0.55), at(long - knob, -w * 0.55), at(long - knob, w * 0.55), at(knob, w * 0.55)];
      const [m, n] = [at(long / 2, -w * 0.2), at(long / 2, w * 0.2)];
      ctx.moveTo(p[0], p[1]);
      ctx.quadraticCurveTo(m[0], m[1], q[0], q[1]);
      ctx.lineTo(r[0], r[1]);
      ctx.quadraticCurveTo(n[0], n[1], s[0], s[1]);
      ctx.closePath();
    },
    color,
  );
}

function limb(b: Bones, joints: readonly Dot[], widths: readonly number[], toes: number, color = b.bone) {
  for (let i = joints.length - 2; i >= 0; i--) bone(b, joints[i], joints[i + 1], widths[i], color);
  const [x, y] = joints[joints.length - 1];
  const w = widths[widths.length - 1];
  for (let i = 0; i < 3; i++) {
    const [dx, dy] = [-toes * (1 - i * 0.42), toes * (0.2 + i * 0.12)];
    solid(b, polygon([x - w * 0.2, y - w * 0.4], [x + dx, y + dy], [x + w * 0.4, y + w * 0.45]), color);
  }
}

interface Row {
  path: readonly Dot[];
  /** Height of a vertebra along the path, from 0 to 1. */
  size: (t: number) => number;
  /** Height of the spine on top of it. */
  spike?: (t: number) => number;
  ribs?: { from: number; to: number; long: (u: number) => number; lean: number };
}

function backbone(b: Bones, { path, size, spike, ribs }: Row, part: 'ribs' | 'back') {
  const { ctx } = b;
  const dense = curve(path, 12);
  const lengths = [0];
  for (let i = 1; i < dense.length; i++) lengths.push(lengths[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = lengths[lengths.length - 1];
  const joints: { x: number; y: number; ux: number; uy: number; t: number; s: number }[] = [];
  let at = 0;
  let k = 1;
  while (at < total && joints.length < 90) {
    const t = at / total;
    const s = Math.max(size(t), b.px * 2.4);
    while (k < dense.length - 1 && lengths[k] < at) k++;
    const span = lengths[k] - lengths[k - 1] || 1;
    const [x, y] = spot(dense[k - 1], dense[k], (at - lengths[k - 1]) / span);
    joints.push({ x, y, ux: (dense[k][0] - dense[k - 1][0]) / span, uy: (dense[k][1] - dense[k - 1][1]) / span, t, s });
    at += s * 0.92;
  }
  if (part === 'ribs') {
    if (!ribs) return;
    const chest = joints.filter(({ t }) => t >= ribs.from && t <= ribs.to);
    const w = Math.max(0.0085, b.px * 1.3);
    for (const [color, wide] of [[b.edge, w + b.hair * 2], [b.bone, w]] as const) {
      for (const { x, y, ux, uy, t, s } of chest) {
        const u = (t - ribs.from) / (ribs.to - ribs.from);
        const long = ribs.long(u);
        const [nx, ny] = [-uy, ux];
        stroke(ctx, color, wide, (c) => {
          c.moveTo(x + nx * s * 0.3, y + ny * s * 0.3);
          c.bezierCurveTo(x + nx * long * 0.3 + ux * long * ribs.lean, y + ny * long * 0.3 + uy * long * ribs.lean, x + nx * long * 0.8 + ux * long * ribs.lean, y + ny * long * 0.8, x + nx * long - ux * long * 0.12, y + ny * long);
        });
      }
    }
    return;
  }
  for (const { x, y, ux, uy, t, s } of [...joints].reverse()) {
    const place = (u: number, v: number): Dot => [x + ux * u - uy * v, y + uy * u + ux * v];
    const high = spike ? spike(t) : 0;
    if (high > 0) solid(b, polygon(place(-s * 0.24, -s * 0.3), place(s * 0.02, -s * 0.45 - high), place(s * 0.24, -s * 0.45 - high * 0.9), place(s * 0.26, -s * 0.3)));
    solid(b, polygon(place(-s * 0.42, -s * 0.42), place(s * 0.36, -s * 0.5), place(s * 0.42, s * 0.42), place(-s * 0.34, s * 0.5)));
  }
}

/** A skull drawn at the end of the neck. `x` runs from the back of the head (0) to the snout (-1). */
function head(b: Bones, at: Dot, size: number, turn: number, draw: () => void) {
  const { ctx } = b;
  ctx.save();
  ctx.translate(at[0], at[1]);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const inner: Bones = { ...b, hair: b.hair / size, px: b.px / size };
  Object.assign(b, { hair: inner.hair, px: inner.px });
  draw();
  Object.assign(b, { hair: inner.hair * size, px: inner.px * size });
  ctx.restore();
}
const teeth = (b: Bones, from: Dot, to: Dot, count: number, long: number) => {
  solid({ ...b, hair: b.hair * 0.6 }, (ctx) => {
    for (let i = 0; i < count; i++) {
      const [p, q] = [spot(from, to, i / count), spot(from, to, (i + 0.86) / count)];
      ctx.moveTo(p[0], p[1]);
      ctx.lineTo((p[0] + q[0]) / 2, (p[1] + q[1]) / 2 + long);
      ctx.lineTo(q[0], q[1]);
      ctx.closePath();
    }
  });
};

interface Animal {
  /** Length in units of the picture. */
  long: number;
  /** Half height against the length. */
  tall: number;
  floor: number | null;
  /** Lines that the hollow follows, with its reach. */
  body: readonly (readonly Dot[])[];
  room: number;
  draw: (b: Bones) => void;
}

const longNeck: Animal = {
  long: 0.98,
  tall: 0.27,
  floor: 0.235,
  room: 0.062,
  body: [[[-0.46, -0.2], [-0.36, -0.2], [-0.22, -0.04], [0, -0.04], [0.14, 0], [0.32, 0.06], [0.5, 0.0]], [[-0.13, 0], [-0.12, 0.2]], [[0.13, 0], [0.12, 0.2]], [[-0.1, 0.05], [0.1, 0.05]]],
  draw(b) {
    limb(b, [[-0.1, 0], [-0.07, 0.1], [-0.085, 0.2]], [0.03, 0.026], 0.03, b.far);
    limb(b, [[0.15, -0.01], [0.18, 0.1], [0.165, 0.2]], [0.034, 0.028], 0.03, b.far);
    const row: Row = {
      path: [[-0.425, -0.205], [-0.36, -0.215], [-0.28, -0.135], [-0.2, -0.05], [-0.08, -0.075], [0.04, -0.08], [0.15, -0.045], [0.26, 0.035], [0.38, 0.065], [0.5, 0.0]],
      size: (t) => (t < 0.35 ? mix(0.017, 0.034, t / 0.35) : t < 0.62 ? 0.036 : mix(0.034, 0.008, (t - 0.62) / 0.38)),
      spike: (t) => (t > 0.28 && t < 0.75 ? 0.02 * Math.sin(((t - 0.28) / 0.47) * Math.PI) : 0),
      ribs: { from: 0.32, to: 0.58, long: (u) => 0.1 + 0.055 * Math.sin(u * Math.PI), lean: 0.1 },
    };
    backbone(b, row, 'ribs');
    backbone(b, row, 'back');
    solid(b, polygon([0.1, -0.075], [0.19, -0.05], [0.17, 0.005], [0.12, 0.01]));
    solid(b, polygon([-0.17, -0.055], [-0.13, -0.065], [-0.09, 0.03], [-0.135, 0.035]));
    limb(b, [[-0.13, 0.02], [-0.155, 0.12], [-0.14, 0.215]], [0.034, 0.029], 0.034);
    limb(b, [[0.13, -0.02], [0.105, 0.105], [0.125, 0.215]], [0.04, 0.032], 0.036);
    head(b, [-0.42, -0.205], 0.092, 0.22, () => {
      solid(b, (c) => {
        c.moveTo(0.12, -0.12);
        c.quadraticCurveTo(-0.1, -0.52, -0.42, -0.3);
        c.quadraticCurveTo(-0.62, -0.12, -1, -0.04);
        c.quadraticCurveTo(-1.08, 0.14, -0.9, 0.16);
        c.lineTo(-0.1, 0.2);
        c.closePath();
      });
      solid(b, polygon([-0.08, 0.2], [-0.95, 0.24], [-0.9, 0.36], [0.0, 0.34]));
      fill(b.ctx, b.hole, disc(-0.25, -0.1, 0.13));
      fill(b.ctx, b.hole, disc(-0.72, 0, 0.07, 0.04));
    });
  },
};

const hunter: Animal = {
  long: 0.74,
  tall: 0.33,
  floor: 0.3,
  room: 0.075,
  body: [[[-0.44, -0.2], [-0.3, -0.18], [-0.12, -0.06], [0.1, -0.05], [0.3, -0.1], [0.5, -0.15]], [[0.04, 0], [0, 0.12], [0.02, 0.26]], [[-0.12, 0.0], [-0.14, 0.1], [0.2, 0.1]]],
  draw(b) {
    limb(b, [[0.06, -0.03], [0.13, 0.08], [0.085, 0.18], [0.12, 0.265]], [0.05, 0.036, 0.028], 0.06, b.far);
    const row: Row = {
      path: [[-0.25, -0.2], [-0.19, -0.16], [-0.1, -0.11], [0.03, -0.085], [0.16, -0.095], [0.32, -0.125], [0.5, -0.17]],
      size: (t) => (t < 0.45 ? mix(0.038, 0.047, t / 0.45) : mix(0.044, 0.01, (t - 0.45) / 0.55)),
      spike: (t) => 0.028 * (1 - t),
      ribs: { from: 0.12, to: 0.4, long: (u) => 0.16 - u * 0.05, lean: 0.12 },
    };
    backbone(b, row, 'ribs');
    backbone(b, row, 'back');
    solid(b, polygon([-0.01, -0.12], [0.12, -0.13], [0.1, -0.05], [0.07, 0.02], [0.02, -0.04]));
    bone(b, [-0.13, -0.005], [-0.15, 0.045], 0.014);
    bone(b, [-0.15, 0.045], [-0.19, 0.03], 0.011);
    solid(b, polygon([-0.19, 0.022], [-0.212, 0.036], [-0.188, 0.037]));
    limb(b, [[0.05, -0.03], [-0.03, 0.085], [0.045, 0.18], [0.005, 0.275]], [0.058, 0.042, 0.032], 0.07);
    head(b, [-0.25, -0.2], 0.25, 0.1, () => {
      solid(b, (c) => {
        c.moveTo(0.02, 0.02);
        c.lineTo(-0.02, 0.17);
        c.lineTo(-0.86, 0.4);
        c.lineTo(-0.9, 0.31);
        c.lineTo(-0.3, 0.14);
        c.closePath();
      });
      teeth({ ...b }, [-0.84, 0.3], [-0.34, 0.16], 6, -0.075);
      solid(b, (c) => {
        c.moveTo(0.04, -0.2);
        c.quadraticCurveTo(-0.2, -0.33, -0.5, -0.24);
        c.quadraticCurveTo(-0.9, -0.22, -0.98, -0.02);
        c.lineTo(-0.94, 0.1);
        c.lineTo(-0.3, 0.05);
        c.lineTo(-0.16, 0.14);
        c.lineTo(0.02, 0.09);
        c.closePath();
      });
      teeth(b, [-0.93, 0.1], [-0.34, 0.05], 7, 0.1);
      fill(b.ctx, b.hole, disc(-0.27, -0.11, 0.075, 0.09));
      fill(b.ctx, b.hole, polygon([-0.42, -0.14], [-0.62, -0.1], [-0.42, -0.02]));
      fill(b.ctx, b.hole, disc(-0.84, -0.08, 0.05, 0.035));
      fill(b.ctx, b.hole, polygon([-0.12, -0.12], [-0.04, -0.12], [-0.05, 0.03], [-0.13, 0.0]));
    });
  },
};

const hornedSkull = (b: Bones) => {
  // Frill, horns and beak. The snout is at -1.
  solid(b, (c) => {
    c.moveTo(-0.32, 0.16);
    c.bezierCurveTo(-0.1, 0.42, 0.3, 0.42, 0.46, 0.2);
    for (let i = 0; i < 6; i++) {
      const [t0, t1] = [i / 6, (i + 1) / 6];
      const edge = (t: number): Dot => [0.46 + Math.sin(t * Math.PI) * 0.16 - t * 0.4, 0.2 - t * 0.82];
      const [m, e] = [edge((t0 + t1) / 2), edge(t1)];
      c.quadraticCurveTo(m[0] + 0.12, m[1] - 0.05, e[0], e[1]);
    }
    c.lineTo(-0.4, -0.16);
    c.closePath();
  });
  fill(b.ctx, b.hole, disc(0.2, -0.2, 0.09, 0.13));
  fill(b.ctx, b.hole, disc(0.2, 0.14, 0.08, 0.07));
  solid(b, (c) => {
    c.moveTo(-0.16, 0.16);
    c.lineTo(-0.3, 0.34);
    c.lineTo(-0.86, 0.36);
    c.lineTo(-0.9, 0.24);
    c.closePath();
  });
  solid(b, (c) => {
    c.moveTo(-0.24, -0.26);
    c.quadraticCurveTo(-0.52, -0.52, -0.86, -0.72);
    c.quadraticCurveTo(-0.66, -0.38, -0.44, -0.14);
    c.closePath();
  });
  solid(b, (c) => {
    c.moveTo(-0.04, -0.2);
    c.quadraticCurveTo(-0.3, -0.36, -0.5, -0.17);
    c.quadraticCurveTo(-0.7, -0.14, -0.74, -0.12);
    c.lineTo(-0.88, -0.34);
    c.quadraticCurveTo(-0.92, -0.12, -0.9, -0.05);
    c.quadraticCurveTo(-1.1, 0.06, -1.04, 0.38);
    c.quadraticCurveTo(-0.9, 0.24, -0.72, 0.24);
    c.lineTo(-0.28, 0.22);
    c.quadraticCurveTo(0.0, 0.14, -0.04, -0.2);
    c.closePath();
  });
  fill(b.ctx, b.hole, disc(-0.32, -0.06, 0.085, 0.075));
  fill(b.ctx, b.hole, disc(-0.82, 0.06, 0.09, 0.075));
};

const horned: Animal = {
  long: 0.66,
  tall: 0.3,
  floor: 0.255,
  room: 0.075,
  body: [[[-0.5, 0], [-0.3, -0.05], [-0.1, -0.09], [0.12, -0.09], [0.32, 0.0], [0.47, 0.08]], [[-0.1, 0], [-0.1, 0.2]], [[0.18, 0], [0.18, 0.2]], [[-0.4, 0.06], [-0.3, 0.06]], [[-0.1, 0.07], [0.15, 0.07]]],
  draw(b) {
    limb(b, [[-0.05, 0.02], [0.0, 0.12], [-0.025, 0.22]], [0.046, 0.038], 0.045, b.far);
    limb(b, [[0.21, -0.03], [0.26, 0.09], [0.235, 0.215]], [0.05, 0.04], 0.045, b.far);
    const row: Row = {
      path: [[-0.2, -0.07], [-0.08, -0.12], [0.06, -0.145], [0.2, -0.11], [0.32, -0.01], [0.47, 0.1]],
      size: (t) => (t < 0.6 ? 0.048 : mix(0.046, 0.013, (t - 0.6) / 0.4)),
      spike: (t) => 0.032 * (1 - t * 0.9),
      ribs: { from: 0.1, to: 0.52, long: (u) => 0.15 + 0.05 * Math.sin(u * Math.PI), lean: 0.12 },
    };
    backbone(b, row, 'ribs');
    backbone(b, row, 'back');
    solid(b, polygon([0.13, -0.15], [0.26, -0.1], [0.23, -0.02], [0.17, 0.0]));
    solid(b, polygon([-0.16, -0.08], [-0.1, -0.1], [-0.05, 0.03], [-0.11, 0.05]));
    limb(b, [[-0.09, 0.03], [-0.13, 0.13], [-0.105, 0.235]], [0.053, 0.044], 0.05);
    limb(b, [[0.19, -0.03], [0.15, 0.1], [0.18, 0.235]], [0.058, 0.046], 0.05);
    head(b, [-0.265, -0.045], 0.27, 0.04, () => hornedSkull(b));
  },
};

const plated: Animal = {
  long: 0.7,
  tall: 0.3,
  floor: 0.235,
  room: 0.07,
  body: [[[-0.46, 0.05], [-0.3, 0.02], [-0.1, -0.12], [0.1, -0.15], [0.28, -0.05], [0.48, -0.04]], [[-0.12, 0], [-0.12, 0.18]], [[0.13, 0], [0.13, 0.18]], [[-0.1, 0.05], [0.12, 0.05]], [[-0.05, -0.2], [0.12, -0.21]]],
  draw(b) {
    limb(b, [[-0.08, 0.02], [-0.05, 0.11], [-0.07, 0.2]], [0.036, 0.03], 0.035, b.far);
    limb(b, [[0.15, -0.04], [0.19, 0.08], [0.17, 0.195]], [0.042, 0.034], 0.035, b.far);
    const row: Row = {
      path: [[-0.4, 0.045], [-0.3, 0.025], [-0.2, -0.045], [-0.06, -0.12], [0.08, -0.14], [0.2, -0.085], [0.33, -0.04], [0.48, -0.06]],
      size: (t) => (t < 0.3 ? mix(0.022, 0.036, t / 0.3) : t < 0.65 ? 0.038 : mix(0.036, 0.012, (t - 0.65) / 0.35)),
      ribs: { from: 0.28, to: 0.58, long: (u) => 0.13 + 0.05 * Math.sin(u * Math.PI), lean: 0.1 },
    };
    const back = curve(row.path, 12);
    const count = 11;
    for (let i = 0; i < count; i++) {
      const t = 0.07 + (i / count) * 0.8;
      const k = Math.min(back.length - 2, Math.floor(t * (back.length - 1)));
      const [p, q] = [back[k], back[k + 1]];
      const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const [ux, uy] = [(q[0] - p[0]) / long, (q[1] - p[1]) / long];
      const s = 0.03 + 0.062 * Math.sin(Math.min(1, t * 1.15) * Math.PI) ** 0.9;
      const at = (u: number, v: number): Dot => [p[0] + ux * u + uy * v, p[1] + uy * u - ux * v];
      solid(b, polygon(at(-s * 0.3, 0.008), at(-s * 0.62, s * 0.62), at(s * 0.06, s * 1.55), at(s * 0.62, s * 0.62), at(s * 0.3, 0.008)), i % 2 ? b.far : b.bone);
    }
    backbone(b, row, 'ribs');
    backbone(b, row, 'back');
    for (const [x, dx] of [[0.43, 0.02], [0.47, 0.05]]) {
      solid(b, polygon([x - 0.012, -0.055], [x + dx, -0.15], [x + 0.014, -0.055]));
      solid(b, polygon([x - 0.012, -0.045], [x + dx + 0.02, 0.03], [x + 0.014, -0.045]));
    }
    solid(b, polygon([0.09, -0.14], [0.19, -0.1], [0.17, -0.03], [0.11, -0.02]));
    solid(b, polygon([-0.17, -0.07], [-0.12, -0.09], [-0.08, 0.01], [-0.13, 0.03]));
    limb(b, [[-0.11, 0.02], [-0.145, 0.11], [-0.12, 0.215]], [0.042, 0.034], 0.04);
    limb(b, [[0.13, -0.05], [0.095, 0.085], [0.12, 0.215]], [0.048, 0.038], 0.04);
    head(b, [-0.39, 0.045], 0.12, -0.1, () => {
      solid(b, polygon([-0.05, 0.2], [-0.86, 0.3], [-0.8, 0.42], [0.04, 0.34]));
      solid(b, (c) => {
        c.moveTo(0.12, -0.12);
        c.quadraticCurveTo(-0.2, -0.42, -0.5, -0.2);
        c.lineTo(-1, 0.04);
        c.lineTo(-0.98, 0.28);
        c.lineTo(-0.1, 0.2);
        c.closePath();
      });
      fill(b.ctx, b.hole, disc(-0.32, -0.04, 0.12));
      fill(b.ctx, b.hole, disc(-0.82, 0.1, 0.06));
    });
  },
};

const flyer: Animal = {
  long: 0.72,
  tall: 0.27,
  floor: null,
  room: 0.055,
  body: [[[-0.45, -0.16], [-0.22, -0.13], [0, 0], [0.24, -0.14], [0.47, 0.06]], [[-0.45, -0.14], [-0.3, 0.0], [0, 0.08], [0.3, 0.02], [0.46, 0.06]], [[0, -0.17], [0, 0.2]], [[0.02, -0.18], [-0.12, -0.22]], [[0.09, -0.02], [0.2, -0.05]], [[-0.1, -0.02], [-0.22, -0.05]]],
  draw(b) {
    const { ctx } = b;
    // The print of the wing skin.
    for (const s of [-1, 1]) {
      const [tipX, tipY] = s < 0 ? [-0.46, -0.15] : [0.47, 0.06];
      const wrist: Dot = [s * 0.23, -0.15];
      fill(ctx, withAlpha(b.bone, 0.34), (c) => {
        c.moveTo(s * 0.04, -0.03);
        c.lineTo(s * 0.12, 0.0);
        c.lineTo(wrist[0], wrist[1]);
        c.quadraticCurveTo(mix(wrist[0], tipX, 0.6), wrist[1] - 0.02, tipX, tipY);
        c.quadraticCurveTo(s * 0.26, 0.02, s * 0.05, 0.15);
        c.closePath();
      });
      bone(b, [wrist[0] + (tipX - wrist[0]) * 0.52, mix(wrist[1], tipY, 0.52) - 0.02], [tipX, tipY], 0.011);
      bone(b, wrist, [wrist[0] + (tipX - wrist[0]) * 0.52, mix(wrist[1], tipY, 0.52) - 0.02], 0.017);
      bone(b, [s * 0.035, -0.035], [s * 0.125, 0.005], 0.026);
      bone(b, [s * 0.125, 0.005], wrist, 0.022);
      for (let i = 0; i < 3; i++) bone(b, wrist, [wrist[0] + s * (0.012 + i * 0.014), wrist[1] - 0.045 + i * 0.01], 0.008);
      limb(b, [[s * 0.018, 0.09], [s * 0.05, 0.145], [s * 0.035, 0.205]], [0.017, 0.013], 0.02);
    }
    backbone(b, { path: [[0, -0.15], [0.004, -0.04], [0, 0.1], [-0.004, 0.17]], size: (t) => (t < 0.75 ? 0.024 : 0.013), ribs: undefined }, 'back');
    const w = Math.max(0.008, b.px * 1.3);
    for (const [color, wide] of [[b.edge, w + b.hair * 2], [b.bone, w]] as const) {
      for (const s of [-1, 1]) {
        for (let i = 0; i < 5; i++) {
          stroke(ctx, color, wide, (c) => {
            c.moveTo(s * 0.012, -0.03 + i * 0.022);
            c.quadraticCurveTo(s * 0.055, -0.03 + i * 0.022, s * (0.045 - i * 0.004), 0.012 + i * 0.022);
          });
        }
      }
    }
    head(b, [0.012, -0.165], 0.22, 0.24, () => {
      solid(b, polygon([-0.04, 0.03], [-0.95, 0.12], [-0.9, 0.17], [0.04, 0.13]));
      solid(b, (c) => {
        c.moveTo(0.1, 0.06);
        c.lineTo(0.1, -0.06);
        c.quadraticCurveTo(0.3, -0.3, 0.52, -0.46);
        c.quadraticCurveTo(0.1, -0.34, -0.16, -0.16);
        c.quadraticCurveTo(-0.5, -0.06, -1.02, 0.06);
        c.lineTo(-0.98, 0.1);
        c.lineTo(-0.1, 0.08);
        c.closePath();
      });
      fill(ctx, b.hole, disc(-0.08, -0.05, 0.05));
      fill(ctx, b.hole, polygon([-0.2, -0.05], [-0.46, 0.01], [-0.22, 0.04]));
    });
  },
};

const swimmer: Animal = {
  long: 0.62,
  tall: 0.2,
  floor: null,
  room: 0.06,
  body: [[[-0.46, 0.06], [-0.25, 0.02], [0, -0.06], [0.2, -0.02], [0.36, 0.06]], [[0.36, 0.06], [0.46, -0.1]], [[0.36, 0.06], [0.42, 0.18]], [[-0.12, 0.06], [-0.05, 0.17]], [[0, -0.1], [0.06, -0.19]], [[-0.1, 0.04], [0.12, 0.04]]],
  draw(b) {
    fill(b.ctx, withAlpha(b.bone, 0.3), polygon([-0.02, -0.1], [0.075, -0.215], [0.1, -0.08]));
    const row: Row = {
      path: [[-0.2, -0.01], [-0.08, -0.06], [0.06, -0.075], [0.2, -0.03], [0.33, 0.05], [0.44, 0.17]],
      size: (t) => (t < 0.5 ? 0.034 : mix(0.033, 0.01, (t - 0.5) / 0.5)),
      spike: (t) => 0.02 * (1 - t),
      ribs: { from: 0.05, to: 0.6, long: (u) => 0.13 * (1 - u * 0.62), lean: 0.26 },
    };
    backbone(b, row, 'ribs');
    backbone(b, row, 'back');
    fill(b.ctx, withAlpha(b.bone, 0.34), polygon([0.33, 0.04], [0.47, -0.14], [0.4, 0.06], [0.45, 0.19]));
    for (const [px, py, size, turn] of [[-0.12, 0.05, 1, 1.05], [0.17, 0.04, 0.62, 1.2]]) {
      for (let row2 = 0; row2 < 5; row2++) {
        for (let i = 0; i < 3; i++) {
          const [u, v] = [(0.012 + row2 * 0.026) * size, (i - 1) * (0.021 - row2 * 0.0025) * size];
          solid(b, disc(px + Math.cos(turn) * u - Math.sin(turn) * v, py + Math.sin(turn) * u + Math.cos(turn) * v, 0.0115 * size * (1 - row2 * 0.1)));
        }
      }
    }
    head(b, [-0.2, 0], 0.27, -0.06, () => {
      solid(b, polygon([-0.02, 0.1], [-0.98, 0.17], [-0.96, 0.21], [0.02, 0.23]));
      solid(b, (c) => {
        c.moveTo(0.08, -0.12);
        c.quadraticCurveTo(-0.18, -0.32, -0.36, -0.08);
        c.lineTo(-1.02, 0.09);
        c.lineTo(-0.98, 0.14);
        c.lineTo(0.02, 0.14);
        c.closePath();
      });
      teeth(b, [-0.96, 0.135], [-0.38, 0.135], 10, 0.035);
      fill(b.ctx, b.hole, disc(-0.17, -0.05, 0.1));
      solid({ ...b, hair: b.hair * 0.6 }, disc(-0.17, -0.05, 0.045));
    });
  },
};

const lonelySkull: Animal = {
  long: 0.34,
  tall: 0.42,
  floor: null,
  room: 0.12,
  body: [[[-0.4, 0.1], [0, 0.0], [0.4, 0.0]], [[-0.34, -0.24], [-0.1, -0.12], [0.24, -0.24]]],
  draw(b) {
    head(b, [0.14, 0.02], 0.62, 0.06, () => hornedSkull(b));
  },
};

const LARGE = [longNeck];
const MIDDLE = [hunter, horned, plated, flyer, swimmer];

// ── Small finds: drawn inside a circle of radius 1 ──────────────────────────

interface Find {
  ctx: Ctx;
  tone: string;
  shade: string;
  light: string;
  /** Width of a thin line. */
  hair: number;
  roll: readonly number[];
}

const ammonite = ({ ctx, tone, shade, light, hair }: Find) => {
  fill(ctx, tone, disc(0, 0, 0.92));
  const turns = 3;
  const at = (t: number) => {
    const r = 0.92 * (1 - t / (turns * TAU)) ** 1.25;
    return [Math.cos(t) * r, Math.sin(t) * r] as Dot;
  };
  stroke(ctx, light, hair, (c) => {
    for (let i = 0; i < 30; i++) {
      const t = (i / 24) * TAU;
      const [p, q] = [at(t + 0.12), at(t + TAU)];
      c.moveTo(p[0], p[1]);
      c.lineTo(mix(p[0], q[0], 0.8), mix(p[1], q[1], 0.8));
    }
  });
  stroke(ctx, shade, hair * 1.5, (c) => {
    for (let i = 0; i <= 80; i++) c.lineTo(...at((i / 80) * turns * TAU));
  });
  fill(ctx, tone, polygon([0.55, 0.05], [1.12, 0.3], [0.96, -0.1]));
};
const trilobite = ({ ctx, tone, shade, light, hair }: Find) => {
  fill(ctx, tone, (c) => {
    c.moveTo(-0.7, -0.25);
    c.bezierCurveTo(-0.72, -1.05, 0.72, -1.05, 0.7, -0.25);
    c.bezierCurveTo(0.68, 0.4, 0.4, 0.98, 0, 1);
    c.bezierCurveTo(-0.4, 0.98, -0.68, 0.4, -0.7, -0.25);
  });
  fill(ctx, light, (c) => {
    c.moveTo(-0.22, -0.3);
    c.lineTo(0.22, -0.3);
    c.lineTo(0.05, 0.9);
    c.lineTo(-0.05, 0.9);
    c.closePath();
  });
  stroke(ctx, shade, hair * 1.3, (c) => {
    for (let i = 0; i < 7; i++) {
      const [y, w] = [-0.24 + i * 0.16, 0.68 - i * i * 0.013];
      c.moveTo(-w, y + 0.06);
      c.quadraticCurveTo(0, y - 0.05, w, y + 0.06);
    }
  });
  fill(ctx, shade, disc(-0.32, -0.52, 0.1, 0.13));
  fill(ctx, shade, disc(0.32, -0.52, 0.1, 0.13));
};
const fern = ({ ctx, tone, hair, roll }: Find) => {
  const bend = (roll[0] - 0.5) * 0.8;
  const stem = curve([[-0.05, 1], [0.02, 0.4], [bend * 0.4, -0.2], [bend, -0.95]], 12);
  stroke(ctx, tone, hair * 1.7, line(...stem));
  for (let i = 3; i < stem.length - 1; i += 2) {
    const [x, y] = stem[i];
    const long = 0.62 * Math.sin((1 - i / stem.length) * Math.PI * 0.72 + 0.2);
    for (const s of [-1, 1]) {
      fill(ctx, tone, (c) => {
        c.moveTo(x, y + 0.045);
        c.quadraticCurveTo(x + s * long * 0.6, y + 0.02, x + s * long, y - long * 0.45);
        c.quadraticCurveTo(x + s * long * 0.4, y - long * 0.34, x, y - 0.045);
        c.closePath();
      });
    }
  }
};
const fish = ({ ctx, tone, shade, hair }: Find) => {
  fill(ctx, tone, (c) => {
    c.moveTo(-0.95, 0.02);
    c.quadraticCurveTo(-0.75, -0.42, -0.42, -0.4);
    c.lineTo(-0.36, 0.38);
    c.quadraticCurveTo(-0.72, 0.36, -0.95, 0.02);
  });
  fill(ctx, shade, disc(-0.66, -0.06, 0.1));
  stroke(ctx, tone, hair * 1.7, line([-0.4, 0], [0.66, 0]));
  stroke(ctx, tone, hair * 1.4, (c) => {
    for (let i = 0; i < 8; i++) {
      const [x, h] = [-0.24 + i * 0.11, 0.38 - i * 0.036];
      c.moveTo(x, 0);
      c.quadraticCurveTo(x + 0.02, -h * 0.7, x + 0.12, -h);
      c.moveTo(x, 0);
      c.quadraticCurveTo(x + 0.02, h * 0.7, x + 0.12, h);
    }
  });
  fill(ctx, tone, polygon([0.62, 0], [0.98, -0.4], [0.86, 0], [0.98, 0.4]));
};
const eggs = ({ ctx, tone, shade, light, roll }: Find) => {
  fill(ctx, shade, disc(0, 0.42, 1, 0.42));
  for (const [i, [x, y]] of ([[-0.36, 0], [0.38, 0.02], [0, -0.1], [-0.56, 0.3], [0.58, 0.32], [0, 0.32]] as const).entries()) {
    fill(ctx, i % 2 ? tone : light, (c) => c.ellipse(x, y, 0.24, 0.34, (roll[i % 6] - 0.5) * 0.6, 0, TAU));
    for (let k = 0; k < 3; k++) fill(ctx, i % 2 ? shade : tone, disc(x - 0.08 + k * 0.08, y - 0.1 + ((k * 0.37 + roll[k]) % 1) * 0.22, 0.034));
  }
};
const claw = ({ ctx, tone, shade, hair }: Find) => {
  fill(ctx, tone, (c) => {
    c.moveTo(-0.75, 0.55);
    c.bezierCurveTo(-0.85, -0.3, 0.1, -0.95, 0.95, -0.15);
    c.bezierCurveTo(0.35, -0.35, -0.1, 0.05, -0.18, 0.72);
    c.closePath();
  });
  stroke(ctx, shade, hair * 1.4, (c) => {
    c.moveTo(-0.46, 0.35);
    c.bezierCurveTo(-0.4, -0.15, 0.05, -0.42, 0.5, -0.32);
  });
};
const looseBone = ({ ctx, tone, light }: Find) => {
  fill(ctx, tone, (c) => {
    for (const [x, y] of [[-0.75, -0.2], [-0.75, 0.2], [0.75, -0.2], [0.75, 0.2]]) disc(x, y, 0.25)(c);
    c.rect(-0.75, -0.17, 1.5, 0.34);
  });
  fill(ctx, light, (c) => c.rect(-0.55, -0.1, 1.1, 0.08));
};
const shell = ({ ctx, tone, shade, hair }: Find) => {
  fill(ctx, tone, (c) => {
    c.moveTo(-0.18, 0.78);
    c.lineTo(-0.92, -0.1);
    c.quadraticCurveTo(-0.6, -0.9, 0, -0.88);
    c.quadraticCurveTo(0.6, -0.9, 0.92, -0.1);
    c.lineTo(0.18, 0.78);
    c.closePath();
  });
  stroke(ctx, shade, hair * 1.3, (c) => {
    for (let i = -3; i <= 3; i++) {
      c.moveTo(i * 0.04, 0.66);
      c.lineTo(i * 0.24, -0.78 + Math.abs(i) * 0.12);
    }
  });
};
const FINDS = [ammonite, fern, trilobite, fish, ammonite, eggs, shell, claw, looseBone, fern];

// ── People, tools and the camp ──────────────────────────────────────────────

interface Crew {
  ctx: Ctx;
  dark: string;
  pale: string;
  wood: string;
  metal: string;
  cloth: readonly string[];
  skins: readonly string[];
  leaf: string;
}

type Job = 'brush' | 'stand' | 'dig' | 'carry';

/** One digger with a hat. Height 1, feet on the origin, facing left. */
function digger({ ctx, dark, pale, wood, metal, cloth, skins }: Crew, job: Job, roll: readonly number[], ground: string) {
  const skin = pick(skins, roll[0]);
  const shirt = contrastingColor(ground, [pick(cloth, roll[1]), ...cloth, pale], 1.5);
  const trousers = contrastingColor(shirt, [pick(withoutColor(cloth, shirt), roll[2]), dark, pale], 1.4);
  const hat = contrastingColor(ground, [pick(withoutColor(cloth, shirt), roll[3]), pale, dark], 1.7);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const kneel = job === 'brush';
  const hip: Dot = kneel ? [0.12, -0.24] : [0, -0.45];
  const neck: Dot = kneel ? [-0.12, -0.5] : job === 'dig' ? [-0.1, -0.76] : [0, -0.8];
  const legs: Dot[][] = kneel ? [[hip, [-0.08, -0.16], [-0.06, -0.03]], [hip, [0.02, -0.05], [0.26, -0.04]]] : job === 'dig' ? [[hip, [-0.14, -0.24], [-0.16, -0.03]], [hip, [0.1, -0.22], [0.16, -0.03]]] : [[hip, [-0.05, -0.23], [-0.07, -0.03]], [hip, [0.06, -0.23], [0.07, -0.03]]];
  for (const leg of legs) {
    stroke(ctx, trousers, 0.13, line(...leg));
    const [x, y] = leg[leg.length - 1];
    stroke(ctx, dark, 0.1, line([x, y], [x - 0.05, y]));
  }
  stroke(ctx, shirt, 0.2, line([neck[0], neck[1] + 0.12], hip));
  const hand: Dot = kneel ? [-0.38, -0.2] : job === 'dig' ? [-0.34, -0.62] : job === 'carry' ? [-0.28, -0.42] : [-0.22, -0.48];
  if (job === 'dig') {
    stroke(ctx, wood, 0.05, line([0.05, -0.42], [-0.58, -0.86]));
    stroke(ctx, metal, 0.07, (c) => {
      c.moveTo(-0.72, -0.62);
      c.quadraticCurveTo(-0.62, -0.9, -0.34, -1.0);
    });
  } else if (job === 'carry') {
    fill(ctx, wood, polygon([-0.5, -0.5], [-0.16, -0.5], [-0.16, -0.28], [-0.5, -0.28]));
    stroke(ctx, pale, 0.045, line([-0.46, -0.5], [-0.2, -0.56]));
  } else if (job === 'brush') {
    stroke(ctx, wood, 0.05, line([-0.34, -0.22], [-0.5, -0.12]));
    fill(ctx, pale, polygon([-0.47, -0.17], [-0.55, -0.08], [-0.62, -0.01], [-0.48, -0.03]));
  }
  stroke(ctx, shirt, 0.09, line([neck[0], neck[1] + 0.12], spot([neck[0], neck[1] + 0.12], hand, 0.55)));
  stroke(ctx, skin, 0.075, line(spot([neck[0], neck[1] + 0.12], hand, 0.55), hand));
  fill(ctx, skin, disc(neck[0] - 0.02, neck[1] - 0.05, 0.1));
  fill(ctx, hat, disc(neck[0] - 0.02, neck[1] - 0.09, 0.21, 0.05));
  fill(ctx, hat, (c) => c.ellipse(neck[0], neck[1] - 0.1, 0.115, 0.13, 0, Math.PI, TAU));
}

const TOOLS: ((crew: Crew, color: string) => void)[] = [
  // Brush
  ({ ctx, metal, pale }, color) => {
    fill(ctx, color, (c) => c.roundRect(-0.95, -0.1, 1.1, 0.2, 0.1));
    fill(ctx, metal, (c) => c.rect(0.12, -0.17, 0.24, 0.34));
    fill(ctx, pale, polygon([0.36, -0.2], [0.95, -0.27], [0.86, 0], [0.95, 0.27], [0.36, 0.2]));
  },
  // Trowel
  ({ ctx, metal, dark }, color) => {
    fill(ctx, color, (c) => c.roundRect(-0.95, -0.13, 0.75, 0.26, 0.12));
    fill(ctx, dark, (c) => c.rect(-0.22, -0.05, 0.3, 0.1));
    fill(ctx, metal, polygon([0.05, -0.32], [0.98, 0], [0.05, 0.32]));
  },
  // Hammer
  ({ ctx, metal, wood }, color) => {
    fill(ctx, wood, (c) => c.roundRect(-0.95, -0.09, 1.6, 0.18, 0.08));
    fill(ctx, color, (c) => c.roundRect(-0.95, -0.12, 0.55, 0.24, 0.1));
    fill(ctx, metal, polygon([0.46, -0.42], [0.78, -0.42], [0.82, 0.3], [0.62, 0.66], [0.5, 0.3]));
  },
  // Bucket
  ({ ctx, metal, dark }, color) => {
    stroke(ctx, metal, 0.08, (c) => c.arc(0, -0.3, 0.52, Math.PI, TAU));
    fill(ctx, color, polygon([-0.6, -0.34], [0.6, -0.34], [0.42, 0.7], [-0.42, 0.7]));
    fill(ctx, dark, disc(0, -0.34, 0.6, 0.14));
  },
];

function campItem(crew: Crew, kind: number, roll: readonly number[], sky: string) {
  const { ctx, dark, pale, wood, metal, cloth, leaf } = crew;
  const color = contrastingColor(sky, [pick(cloth, roll[0]), ...cloth], 1.35);
  const second = contrastingColor(color, [pick(withoutColor(cloth, color), roll[1]), pale, dark], 1.3);
  if (kind === 0) {
    // Tent
    fill(ctx, color, polygon([-0.95, 0], [-0.5, -0.95], [0.42, -0.95], [0.95, 0]));
    fill(ctx, lerpColor(color, dark, 0.28), polygon([-0.95, 0], [-0.5, -0.95], [-0.08, 0]));
    fill(ctx, second, polygon([-0.62, 0], [-0.5, -0.7], [-0.36, 0]));
    stroke(ctx, dark, 0.035, line([-0.5, -0.95], [-0.5, -1.12]));
    fill(ctx, second, polygon([-0.5, -1.3], [-0.16, -1.2], [-0.5, -1.1]));
    stroke(ctx, wood, 0.03, line([0.42, -0.95], [1.12, 0]));
  } else if (kind === 1) {
    // Palm-like tree fern
    stroke(ctx, wood, 0.11, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.1, -0.6, -0.02, -1.15);
    });
    for (let i = 0; i < 7; i++) {
      const turn = Math.PI + (i / 6) * Math.PI;
      const [x, y] = [Math.cos(turn) * 0.62, Math.sin(turn) * 0.42];
      fill(ctx, i % 2 ? leaf : lerpColor(leaf, dark, 0.28), (c) => {
        c.moveTo(-0.02, -1.2);
        c.quadraticCurveTo(x * 0.6, -1.3 + y, x, -1.02 + y * 0.72);
        c.quadraticCurveTo(x * 0.6, -1.12 + y * 0.6, -0.02, -1.1);
      });
    }
  } else if (kind === 2) {
    // Truck
    fill(ctx, color, (c) => c.roundRect(-0.95, -0.52, 0.62, 0.42, 0.08));
    fill(ctx, color, polygon([-0.6, -0.5], [-0.5, -0.82], [-0.14, -0.82], [-0.14, -0.12], [-0.6, -0.12]));
    fill(ctx, pale, polygon([-0.53, -0.52], [-0.46, -0.74], [-0.24, -0.74], [-0.24, -0.52]));
    fill(ctx, second, (c) => c.roundRect(-0.1, -0.6, 1.05, 0.46, 0.05));
    for (const [x, y, r] of [[0.15, -0.66, 0.16], [0.46, -0.72, 0.2], [0.74, -0.64, 0.14]]) fill(ctx, metal, disc(x, y, r));
    fill(ctx, second, (c) => c.rect(-0.1, -0.6, 1.05, 0.3));
    for (const x of [-0.6, 0.55]) {
      fill(ctx, dark, disc(x, -0.13, 0.18));
      fill(ctx, metal, disc(x, -0.13, 0.08));
    }
  } else {
    // Tripod with a hoist and a crate
    stroke(ctx, wood, 0.06, line([-0.55, 0], [0, -1.25], [0.5, 0]));
    stroke(ctx, wood, 0.06, line([0, -1.25], [0.12, -0.02]));
    stroke(ctx, dark, 0.03, line([0, -1.2], [-0.05, -0.62]));
    fill(ctx, color, (c) => c.rect(-0.3, -0.62, 0.5, 0.36));
    stroke(ctx, second, 0.045, line([-0.3, -0.62], [0.2, -0.26]));
    stroke(ctx, second, 0.045, line([0.2, -0.62], [-0.3, -0.26]));
  }
}

// scheme-mode: semantic — bg sky, foregrounds as layers of rock, palest colour for the bones
export const dinosaurFossilDig: PatternGenerator = {
  name: 'dinosaur-fossil-dig',
  displayName: 'Dinosaur Fossil Dig',
  description:
    'Dinosaur skeletons half uncovered in coloured layers of rock: a long neck, a horned skull, a hunter, a plated back, a flyer and a swimmer, with ammonites, ferns, footprints, string grids, brushes and tiny diggers. Palaeontology, prehistoric.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boneSize = getParam(options, paramDefs, 'boneSize');
    const finds = getParam(options, paramDefs, 'finds');
    const strata = Math.round(getParam(options, paramDefs, 'strata'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 12);
    const place = forkPlaces(rand);

    // ── Colours ──
    const glow = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.2);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => glow(p) - glow(q));
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.35);
    let dark = lerpColor(sorted[0], '#000000', 0.1);
    for (let i = 0; i < 6 && contrastRatio(dark, pale) < 7; i++) dark = lerpColor(dark, '#000000', 0.25);
    const rich = pool.length > 2;
    const night = contrastRatio(bg, pale) > contrastRatio(bg, dark);
    /** Bones stay clear on every layer, so no layer may be too pale. */
    const deepen = (color: string, ratio: number) => {
      let deep = color;
      for (let i = 0; i < 12 && contrastRatio(deep, pale) < ratio; i++) deep = lerpColor(deep, dark, 0.13);
      return deep;
    };
    const earths = rich
      ? pool.map((color) => deepen(lerpColor(color, dark, night ? 0.3 : 0.08), night ? 3.6 : 3))
      : [0.12, 0.34, 0.22, 0.46].map((t) => deepen(lerpColor(lerpColor(pool[0], dark, night ? 0.45 : 0.1), night ? dark : pale, t), 2.9));
    const leaf = rich ? nearestHue(pool, 130) : lerpColor(bg, pool[0], 0.8);
    const wood = rich ? lerpColor(nearestHue(pool, 28), dark, 0.25) : lerpColor(bg, pool[0], 0.55);
    const natural = hasWarmth([bg, ...fgColors]);
    const crew: Crew = {
      ctx,
      dark,
      pale,
      wood,
      metal: lerpColor(pale, dark, 0.36),
      cloth: rich ? pool : [pool[0], pale, lerpColor(pool[0], pale, 0.5)],
      skins: natural ? ([[26, 62, 76], [24, 54, 62], [21, 46, 44], [18, 42, 32]] as const).map(([h, s, l]) => rgbToHex(...hslToRgb(h, s, l))) : [0.2, 0.42, 0.62].map((t) => lerpColor(pale, dark, t)),
      leaf,
    };

    const frame = enterVisibleFrame(ctx, options);
    const unit = Math.min(frame.width, frame.height) / granularity;
    const [W, H] = [frame.width / unit, frame.height / unit];
    const px = 1 / unit;
    ctx.beginPath();
    ctx.rect(0, 0, frame.width, frame.height);
    ctx.clip();
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // ── Sky ──
    const GROUND = 0.17;
    const surface = (x: number) => GROUND + Math.sin(x * 2.3 + scene[0] * TAU) * 0.014 + Math.sin(x * 5.1 + scene[1] * TAU) * 0.006;
    const sky = rich ? lerpColor(bg, nearestHue(pool, 205), night ? 0.16 : 0.2) : lerpColor(bg, pool[0], 0.08);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, GROUND + 0.1);
    const sunX = W * mix(0.15, 0.85, scene[2]);
    fill(ctx, rich ? nearestHue(pool, 44) : lerpColor(sky, pool[0], 0.35), disc(sunX, 0.085, 0.05));
    const hill = (shift: number, high: number, color: string) => fill(ctx, color, (c) => {
      c.moveTo(-0.1, GROUND + 0.1);
      for (let x = -0.1; x <= W + 0.1; x += 0.06) c.lineTo(x, GROUND - high * (0.55 + 0.45 * Math.sin(x * 3.1 + shift) * Math.cos(x * 1.3 + shift * 2)));
      c.lineTo(W + 0.1, GROUND + 0.1);
    });
    hill(scene[3] * TAU, 0.1, lerpColor(sky, earths[0], 0.28));
    hill(scene[4] * TAU, 0.06, lerpColor(sky, earths[Math.min(1, earths.length - 1)], 0.5));

    // ── Layers of rock ──
    const deck = earths.map((color, i) => [place(8, i)(), color] as const).sort((p, q) => p[0] - q[0]).map(([, color]) => color);
    const band = 1 / strata;
    const seam = (i: number) => {
      const [a, b, c, drop] = rolls(place(1, i), 4);
      const base = GROUND + (i - 0.5 + (drop - 0.5) * 0.5) * band;
      return (x: number) => (i === 0 ? surface(x) : Math.max(surface(x) + 0.02, base + (Math.sin(x * 1.7 + scene[5] * TAU + i * 0.25) * 0.4 + Math.sin(x * 3.4 + a * TAU) * 0.14 + Math.sin(x * 7.3 + b * TAU) * 0.05 * (0.5 + c)) * Math.min(band, 0.24)));
    };
    const layers = Math.ceil((H - GROUND) / band) + 2;
    const under = (y: (x: number) => number, lift = 0): Trace => (c) => {
      c.moveTo(-0.1, H + 0.2);
      for (let x = -0.1; x <= W + 0.14; x += 0.04) c.lineTo(x, y(x) + lift);
      c.lineTo(W + 0.14, H + 0.2);
      c.closePath();
    };
    for (let i = 0; i < layers; i++) {
      const color = deck[i % deck.length];
      const [style, rough] = rolls(place(2, i), 2);
      const top = seam(i);
      fill(ctx, color, under(top));
      if (i > 0) fill(ctx, withAlpha(dark, 0.16), (c) => {
        for (let x = -0.1; x <= W + 0.14; x += 0.04) c.lineTo(x, top(x));
        for (let x = W + 0.14; x >= -0.1; x -= 0.04) c.lineTo(x, top(x) + 0.013);
        c.closePath();
      });
      // Pebbles, dashes or fine seams set the layers apart without colour.
      const mark = lerpColor(color, i % 2 ? pale : dark, 0.2);
      const cell = 0.075;
      if (cell * unit < 9) continue;
      for (let k = -1; k * cell < W + 0.1; k++) {
        for (let row = 0; row < Math.ceil((band * 1.6) / cell); row++) {
          const [dx, dy, s] = rolls(place(3, i, k, row), 3);
          const x = (k + dx) * cell;
          const y = top(x) + 0.03 + (row + dy) * cell;
          if (y > H + 0.05 || s < 0.25) continue;
          if (style < 0.34) fill(ctx, mark, (c) => c.ellipse(x, y, 0.005 + s * 0.011, 0.004 + s * 0.007, dx, 0, TAU));
          else if (style < 0.67) stroke(ctx, mark, Math.max(px, 0.0045), line([x, y], [x + 0.018 + s * 0.02, y + (dx - 0.5) * 0.004]));
          else if (rough < 0.5) stroke(ctx, mark, Math.max(px, 0.004), line([x - 0.009, y + 0.012], [x, y], [x + 0.01, y + 0.01]));
          else fill(ctx, mark, disc(x, y, 0.0035 + s * 0.004));
        }
      }
    }
    const grass = rich ? lerpColor(leaf, dark, 0.1) : lerpColor(bg, pool[0], 0.7);
    fill(ctx, grass, (c) => {
      for (let x = -0.1; x <= W + 0.14; x += 0.03) c.lineTo(x, surface(x) - 0.005);
      for (let x = W + 0.14; x >= -0.1; x -= 0.03) c.lineTo(x, surface(x) + 0.014 + Math.abs(Math.sin(x * 40)) * 0.006);
      c.closePath();
    });
    const layerColor = (x: number, y: number) => {
      let i = 0;
      while (i < layers - 1 && seam(i + 1)(x) < y) i++;
      return deck[i % deck.length];
    };

    // ── Camp on the ground ──
    const camp = Math.max(1, Math.round(W / 0.27));
    for (let i = 0; i < camp; i++) {
      const roll = rolls(place(4, i), 8);
      const x = ((i + 0.5 + (roll[7] - 0.5) * 0.5) / camp) * W;
      const size = 0.052 + roll[6] * 0.022;
      ctx.save();
      ctx.translate(x, surface(x) + 0.001);
      ctx.scale(size * (roll[5] < 0.5 ? 1 : -1), size);
      const kind = [0, 1, 2, 1, 3, 1][(i + Math.floor(scene[6] * 6)) % 6];
      campItem(crew, kind, roll, sky);
      ctx.restore();
      if (roll[4] < 0.75) {
        const dx = x + (roll[3] < 0.5 ? -0.095 : 0.095);
        ctx.save();
        ctx.translate(dx, surface(dx));
        ctx.scale(0.064 * (roll[2] < 0.5 ? 1 : -1), 0.064);
        digger(crew, roll[1] < 0.35 ? 'carry' : roll[1] < 0.6 ? 'dig' : 'stand', roll, sky);
        ctx.restore();
      }
    }

    // ── Where everything lies ──
    interface Site {
      x: number;
      y: number;
      hw: number;
      hh: number;
      roll: number[];
      tier: number;
      index: number;
    }
    const sites: Site[] = [];
    const deep = H - GROUND;
    const tryPlace = (tier: number, index: number, hw: number, hh: number, gap: number, tries: number, centre?: Dot) => {
      const own = place(5, tier, index);
      const roll = rolls(own, 12);
      for (let n = 0; n < tries; n++) {
        const [u, v] = [own(), own()];
        const x = centre && n === 0 ? centre[0] : mix(tier === 0 ? hw * 0.75 : -hw * 0.35, tier === 0 ? W - hw * 0.75 : W + hw * 0.35, u);
        const y = centre && n === 0 ? centre[1] : mix(GROUND + 0.035 + hh, tier === 0 ? Math.max(GROUND + 0.04 + hh, H - hh * 0.95) : H + hh * 0.3, v);
        if (sites.some((other) => Math.abs(other.x - x) < other.hw + hw + gap && Math.abs(other.y - y) < other.hh + hh + gap)) continue;
        sites.push({ x, y, hw, hh, roll, tier, index });
        return;
      }
    };
    const area = W * deep;
    const kindOf = (site: Site) => (site.tier === 0 ? LARGE[0] : site.tier === 1 ? MIDDLE[(site.index + Math.floor(scene[7] * 5)) % MIDDLE.length] : lonelySkull);
    const lead = scene[8] < 0.62 ? longNeck : pick([hunter, horned, plated], scene[9]);
    for (let i = 0; i < Math.min(260, Math.ceil(area * 0.42)); i++) {
      const hero = i === 0 ? lead : longNeck;
      const scale = (hero === longNeck ? 0.98 : 0.92) * boneSize;
      if (i === 0) {
        tryPlace(hero === longNeck ? 0 : 3, i, (scale * 1.02) / 2, scale * hero.tall, 0.02, 40, [W * mix(0.4, 0.6, scene[10]), GROUND + 0.05 + scale * hero.tall + Math.max(0, deep - scale * hero.tall * 2 - 0.1) * mix(0.15, 0.6, scene[11])]);
      } else tryPlace(0, i, (scale * 1.02) / 2, scale * hero.tall, 0.02, 26);
    }
    for (let i = 0; i < Math.min(500, Math.ceil(area * 2.6)); i++) {
      const animal = MIDDLE[(i + Math.floor(scene[7] * 5)) % MIDDLE.length];
      const scale = animal.long * boneSize * mix(0.86, 1.06, place(6, i)());
      tryPlace(1, i, scale * 0.52, scale * animal.tall, 0.014, 30);
    }
    for (let i = 0; i < Math.min(300, Math.ceil(area * 1.2)); i++) tryPlace(2, i, 0.17 * boneSize, 0.125 * boneSize, 0.012, 16);
    const small = Math.min(2400, Math.ceil(area * 38));
    for (let i = 0; i < small; i++) {
      const r = mix(0.028, 0.064, place(7, i)() ** 1.5);
      tryPlace(4, i, r, r, 0.012, 10);
    }

    // ── Bones in their hollows ──
    const drawSkeleton = (site: Site) => {
      const animal = site.tier === 3 ? lead : kindOf(site);
      const { x, y, hw, roll } = site;
      const long = site.tier === 2 ? 0.34 * boneSize : (hw * 2) / (site.tier === 1 ? 1.04 : 1.02);
      const soil = layerColor(x, y);
      const mirror = roll[0] < 0.5 ? 1 : -1;
      const local = px / long;
      const turn = animal.floor === null ? (roll[1] - 0.5) * 0.36 : 0;
      const bones: Bones = {
        ctx,
        bone: pale,
        far: lerpColor(pale, soil, 0.42),
        edge: lerpColor(soil, dark, 0.62),
        hole: lerpColor(soil, dark, 0.55),
        hair: Math.max(0.0052, local * 0.75),
        px: local,
      };
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(long * mirror, long);
      ctx.rotate(turn);

      const hollow: Trace = (c) => {
        let n = 0;
        for (const path of animal.body) {
          const dense = curve(path, 5);
          for (const [bx, by] of dense) {
            const r = animal.room * (0.88 + 0.26 * ((roll[n % 12] * 5 + n * 0.37) % 1));
            n++;
            c.moveTo(bx + r, by);
            c.arc(bx, by, r, 0, TAU);
          }
        }
        if (animal.floor === null) return;
        const [low, high] = [animal.floor + 0.01, animal.floor - 0.15];
        polygon([-0.37, low], [-0.4 + roll[5] * 0.03, high + 0.05], [-0.33, high + 0.012], [-0.2, high - 0.01], [0.3, high + 0.004], [0.41, high + 0.03], [0.44 - roll[6] * 0.03, high + 0.08], [0.42, low])(c);
      };
      // One end may still be under the soil.
      const buried = roll[2] < 0.55 && site.tier !== 2;
      const edgeAt = roll[3] < 0.6 ? 0.27 + roll[4] * 0.1 : 0.42;
      if (buried) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(edgeAt - 0.03, -1, 2, 2);
        ctx.clip();
        const ghost = lerpColor(soil, pale, 0.3);
        animal.draw({ ...bones, bone: ghost, far: ghost, edge: ghost, hole: soil, hair: local * 0.2 });
        ctx.restore();
      }
      ctx.save();
      if (buried) {
        ctx.beginPath();
        ctx.moveTo(-2, -2);
        ctx.lineTo(edgeAt, -2);
        for (let i = 0; i <= 16; i++) ctx.lineTo(edgeAt + (((roll[i % 12] * 7 + i * 0.41) % 1) - 0.5) * 0.045, -0.4 + (i / 16) * 0.8);
        ctx.lineTo(edgeAt, 2);
        ctx.lineTo(-2, 2);
        ctx.closePath();
        ctx.clip();
      }
      ctx.save();
      ctx.beginPath();
      hollow(ctx);
      ctx.clip();
      ctx.fillStyle = withAlpha(pale, night ? 0.17 : 0.24);
      ctx.fillRect(-1, -1, 2, 1 + (animal.floor === null ? 1 : animal.floor + 0.01));
      ctx.restore();
      // String grid with pegs
      if (site.tier !== 2 && roll[5] < 0.62) {
        const step = 0.16;
        const [gx, gy] = [-0.4 + roll[6] * 0.1, -Math.min(0.24, animal.tall * 0.85)];
        const [nx, ny] = [4, Math.max(2, Math.round((animal.tall * 1.5) / step))];
        const cord = withAlpha(pale, 0.62);
        stroke(ctx, cord, Math.max(0.0034, local * 0.7), (c) => {
          for (let i = 0; i <= nx; i++) {
            c.moveTo(gx + i * step, gy - 0.02);
            c.lineTo(gx + i * step, gy + ny * step + 0.02);
          }
          for (let i = 0; i <= ny; i++) {
            c.moveTo(gx - 0.02, gy + i * step);
            c.lineTo(gx + nx * step + 0.02, gy + i * step);
          }
        });
      }
      animal.draw(bones);
      ctx.restore();
      ctx.restore();

      // People and tools beside the bones
      if (animal.floor !== null) {
        const floor = y + animal.floor * long;
        for (const [n, share] of [-0.31, 0.02, 0.24].entries()) {
          const own = rolls(place(9, site.tier, site.index, n), 8);
          if (own[7] > (n === 0 ? 0.85 : 0.55)) continue;
          if (buried && share > edgeAt - 0.08) continue;
          ctx.save();
          ctx.translate(x + share * long * mirror, floor);
          ctx.scale(0.068 * (own[5] < 0.5 ? 1 : -1), 0.068);
          digger(crew, own[4] < 0.55 ? 'brush' : own[4] < 0.8 ? 'dig' : 'stand', own, lerpColor(layerColor(x, floor), pale, 0.24));
          ctx.restore();
        }
      }
    };

    const drawFind = (site: Site) => {
      const { x, y, hw: r, roll, index } = site;
      const soil = layerColor(x, y);
      if (roll[8] > finds) return;
      ctx.save();
      ctx.translate(x, y);
      if (roll[9] < 0.14) {
        // A tool in a pale cut
        ctx.rotate((roll[1] - 0.5) * 1.4);
        ctx.scale(r * 0.95, r * 0.95);
        pick(TOOLS, roll[2])(crew, contrastingColor(soil, [pick(crew.cloth, roll[3]), ...crew.cloth, pale], 1.7));
      } else if (roll[9] < 0.26) {
        // Footprints
        const tone = lerpColor(soil, dark, 0.4);
        ctx.rotate(roll[1] * TAU);
        for (const [n, side] of [[-1, -0.28], [0, 0.28], [1, -0.28]]) {
          ctx.save();
          ctx.translate(n * r * 0.72, side * r);
          ctx.scale(r * 0.36, r * 0.36);
          fill(ctx, tone, (c) => {
            for (const turn of [-0.62, 0, 0.62]) {
              const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
              c.moveTo(-0.5 - sin * 0.22, cos * 0.22);
              c.quadraticCurveTo(cos * 0.6 - sin * 0.3, sin * 0.6 + cos * 0.3, cos * 1.1, sin * 1.1);
              c.quadraticCurveTo(cos * 0.6 + sin * 0.3, sin * 0.6 - cos * 0.3, -0.5 + sin * 0.22, -cos * 0.22);
            }
            disc(-0.45, 0, 0.34)(c);
          });
          ctx.restore();
        }
      } else {
        const picked = pick(withoutColor(crew.cloth, soil), roll[3]);
        const tone = roll[10] < 0.55 ? pale : contrastingColor(soil, [lerpColor(picked, pale, 0.35), pale], 1.7);
        if (r * unit > 8) {
          // A small pale cut around the find
          fill(ctx, withAlpha(pale, night ? 0.14 : 0.2), (c) => {
            for (let i = 0; i < 9; i++) {
              const [t, d] = [(i / 9) * TAU, r * (1.12 + roll[i] * 0.28)];
              c.lineTo(Math.cos(t) * d, Math.sin(t) * d);
            }
            c.closePath();
          });
        }
        ctx.rotate((roll[1] - 0.5) * 1.6);
        ctx.scale(r * 0.92, r * 0.92);
        FINDS[(index + Math.floor(roll[0] * 3)) % FINDS.length]({ ctx, tone, shade: lerpColor(soil, dark, 0.45), light: lerpColor(tone, soil, 0.32), hair: Math.max(0.06, px / r), roll });
      }
      ctx.restore();
    };

    for (const site of sites) if (site.tier === 4) drawFind(site);
    for (const site of sites) if (site.tier === 2) drawSkeleton(site);
    for (const site of sites) if (site.tier === 1) drawSkeleton(site);
    for (const site of sites) if (site.tier === 0 || site.tier === 3) drawSkeleton(site);
    ctx.restore();
  },
};
