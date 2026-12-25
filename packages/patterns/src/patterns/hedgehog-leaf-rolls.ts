import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hedgehogSize', label: 'Hedgehog Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spines', label: 'Spines (few to many)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'leaves', label: 'Leaves', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.018,
  ) {}
  /** A filled shape with a dark rim of its own colour. */
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * Math.max(rim, 0.7 / this.pixel);
    ctx.strokeStyle = lerpColor(color, this.ink, 0.74);
    ctx.stroke();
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
  flat(color: string, trace: (ctx: Ctx) => void) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fill();
  }
  patch(color: string, points: readonly Dot[]) {
    this.flat(color, (ctx) => through(ctx, points, true));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.flat(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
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
  /** A round line with a dark rim: legs, arms, tails. */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.74), width + 2 * Math.max(this.rim, 0.7 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

interface Look {
  ink: string;
  pale: string;
  fur: string;
  tip: string;
  blush: string;
  leafs: string[];
  coats: string[];
  apple: string;
  caps: string[];
  stem: string;
  green: string;
  gold: string;
}

// ── Leaves, each about 2 long, stem at the bottom ───────────────────────────

type LeafKind = (pen: Pen, color: string, vein: string) => void;

const veins = (pen: Pen, vein: string, pairs: readonly (readonly [number, number, number])[], top = -0.8) => {
  if (pen.pixel < 7) return;
  pen.line(vein, 0.06, [0, 1.05], [0.02, 0.1], [0, top]);
  for (const [y, x, up] of pairs) {
    pen.line(vein, 0.04, [0, y], [x, y - up]);
    pen.line(vein, 0.04, [0, y], [-x, y - up]);
  }
};
const mirrored = (half: readonly Dot[]): Dot[] => [...half, ...[...half].reverse().map(([x, y]): Dot => [-x, y])];

const maple: LeafKind = (pen, color, vein) => {
  const half: Dot[] = [[0, -1], [0.13, -0.68], [0.3, -0.76], [0.26, -0.36], [0.5, -0.58], [0.58, -0.44], [0.93, -0.42], [0.76, -0.14], [0.88, 0], [0.46, 0.24], [0.52, 0.42], [0.1, 0.38], [0.04, 0.42]];
  pen.line(vein, 0.09, [0, 0.36], [0.06, 0.75], [0, 1.05]);
  pen.poly(color, mirrored(half));
  veins(pen, vein, [[0.3, 0.7, 0.6], [0.32, 0.4, 0]], -0.72);
};
const oak: LeafKind = (pen, color, vein) => {
  const half: Dot[] = [[0, -0.98], [0.24, -0.9], [0.28, -0.7], [0.2, -0.56], [0.46, -0.5], [0.5, -0.28], [0.27, -0.14], [0.54, -0.06], [0.54, 0.2], [0.24, 0.24], [0.36, 0.36], [0.28, 0.54], [0.05, 0.68]];
  pen.line(vein, 0.09, [0, 0.6], [0.03, 1.05]);
  pen.blob(color, mirrored(half));
  veins(pen, vein, [[-0.36, 0.3, 0.12], [0.1, 0.34, 0.12], [0.45, 0.2, 0.06]]);
};
const birch: LeafKind = (pen, color, vein) => {
  const half: Dot[] = [[0, -1]];
  for (let i = 1; i <= 9; i++) {
    const t = i / 9;
    const w = 0.66 * Math.sin(Math.PI * t ** 1.25) ** 0.8 + 0.03;
    half.push([w + 0.05, -1 + t * 1.58 + 0.03], [w - 0.05, -1 + t * 1.58 + 0.05]);
  }
  pen.line(vein, 0.09, [0, 0.55], [-0.04, 1.05]);
  pen.poly(color, mirrored(half));
  veins(pen, vein, [[-0.3, 0.3, 0.24], [0.02, 0.46, 0.3], [0.34, 0.42, 0.26]], -0.85);
};
const ginkgo: LeafKind = (pen, color, vein) => {
  pen.line(color, 0.11, [0, 0.4], [0.08, 0.8], [0, 1.08]);
  pen.blob(color, [[0, 0.5], [0.3, 0.24], [0.72, 0.06], [0.98, -0.2], [0.84, -0.52], [0.46, -0.74], [0.12, -0.78], [0, -0.4], [-0.12, -0.78], [-0.46, -0.74], [-0.84, -0.52], [-0.98, -0.2], [-0.72, 0.06], [-0.3, 0.24]]);
  if (pen.pixel < 7) return;
  for (const a of [-1.05, -0.75, -0.45, -0.18, 0.18, 0.45, 0.75, 1.05]) pen.line(vein, 0.035, [Math.sin(a) * 0.14, 0.4 - Math.cos(a) * 0.12], [Math.sin(a) * 0.84, 0.24 - Math.cos(a) * 0.78]);
};
const willow: LeafKind = (pen, color, vein) => {
  pen.line(vein, 0.09, [0, 0.8], [0.03, 1.08]);
  pen.blob(color, mirrored([[0, -1.05], [0.13, -0.66], [0.24, -0.1], [0.18, 0.5], [0.03, 0.86]]));
  veins(pen, vein, [[-0.4, 0.09, 0.12], [-0.05, 0.13, 0.14], [0.3, 0.12, 0.14]], -0.9);
};
const linden: LeafKind = (pen, color, vein) => {
  pen.line(vein, 0.09, [0, 0.4], [-0.05, 1.05]);
  pen.blob(color, mirrored([[0, -1], [0.18, -0.72], [0.56, -0.36], [0.76, 0.06], [0.62, 0.44], [0.3, 0.56], [0.04, 0.42]]));
  veins(pen, vein, [[-0.2, 0.34, 0.22], [0.08, 0.52, 0.22], [0.32, 0.5, 0.02]], -0.8);
};
const rowan: LeafKind = (pen, color, vein) => {
  pen.line(vein, 0.09, [0, 1.05], [0.04, 0.2], [0, -0.6]);
  for (const [y, long] of [[-0.42, 0.4], [-0.02, 0.5], [0.4, 0.46]]) {
    for (const side of [-1, 1]) pen.ball(color, side * long * 0.92, y - 0.12, long * 0.62, 0.15, side * -0.45);
  }
  pen.ball(color, 0, -0.76, 0.15, 0.3);
};
const LEAVES: readonly LeafKind[] = [maple, oak, birch, ginkgo, willow, linden, rowan];

// ── Things that lie in the garden ───────────────────────────────────────────

function drawApple(pen: Pen, look: Look, color: string) {
  pen.line(look.stem, 0.12, [0.02, -0.6], [0.06, -0.86], [0.18, -1]);
  pen.blob(look.green, [[0.1, -0.76], [0.36, -1.02], [0.7, -0.92], [0.46, -0.7]]);
  pen.blob(color, [[0, -0.58], [0.4, -0.74], [0.82, -0.44], [0.86, 0.1], [0.56, 0.66], [0.22, 0.82], [0, 0.74], [-0.22, 0.82], [-0.56, 0.66], [-0.86, 0.1], [-0.82, -0.44], [-0.4, -0.74]]);
  pen.patch(lerpColor(color, look.ink, 0.2), [[0.86, 0.1], [0.56, 0.66], [0.22, 0.82], [0, 0.74], [0.4, 0.5], [0.7, 0]]);
  pen.disc(lerpColor(color, look.pale, 0.6), -0.48, -0.22, 0.13, 0.24, 0.4);
  pen.line(lerpColor(color, look.ink, 0.5), 0.06, [-0.2, -0.56], [0, -0.48], [0.2, -0.56]);
}

function drawMushroom(pen: Pen, look: Look, cap: string, tall = 1) {
  const foot = 0.95;
  pen.blob(look.fur, [[-0.2, -0.1], [-0.22, 0.4 * tall], [-0.32, foot - 0.1], [0, foot], [0.32, foot - 0.1], [0.22, 0.4 * tall], [0.2, -0.1]]);
  pen.blob(lerpColor(look.fur, look.ink, 0.22), [[-0.8, -0.08], [0, 0.18], [0.8, -0.08], [0, -0.2]]);
  pen.form(cap, (c) => {
    c.moveTo(-0.92, -0.04);
    c.bezierCurveTo(-0.86, -1.16, 0.86, -1.16, 0.92, -0.04);
    c.quadraticCurveTo(0.86, 0.1, 0.6, 0.02);
    c.quadraticCurveTo(0, -0.18, -0.6, 0.02);
    c.quadraticCurveTo(-0.86, 0.1, -0.92, -0.04);
  });
  const dot = contrastingColor(cap, [look.pale, look.ink], 1.4);
  for (const [x, y, r] of [[-0.44, -0.34, 0.15], [0.04, -0.6, 0.17], [0.5, -0.3, 0.13], [0.06, -0.24, 0.08], [-0.26, -0.72, 0.07]]) pen.disc(dot, x, y, r, r * 0.8);
}

function drawAcorn(pen: Pen, look: Look) {
  pen.blob(look.gold, [[-0.5, -0.1], [-0.44, 0.44], [0, 0.95], [0.44, 0.44], [0.5, -0.1]]);
  pen.disc(lerpColor(look.gold, look.pale, 0.5), -0.2, 0.24, 0.09, 0.22, 0.15);
  pen.line(look.stem, 0.14, [0, -0.6], [0.1, -0.95]);
  pen.blob(look.stem, [[-0.66, -0.08], [-0.5, -0.5], [0, -0.68], [0.5, -0.5], [0.66, -0.08], [0, 0.08]]);
}

function drawBerries(pen: Pen, look: Look, color: string) {
  for (const [x, y] of [[-0.4, 0.3], [0.38, 0.36], [0, 0.66], [0.02, 0.06]]) {
    pen.line(look.stem, 0.07, [0, -0.9], [x * 0.7, y - 0.5], [x, y]);
    pen.ball(color, x, y, 0.29);
    pen.disc(lerpColor(color, look.pale, 0.65), x - 0.09, y - 0.1, 0.07);
  }
}

// ── Spines ──────────────────────────────────────────────────────────────────

interface Coat {
  x: number;
  y: number;
  rx: number;
  ry: number;
  /** Where the coat starts and ends; a full turn makes a ball. */
  from: number;
  to: number;
  /** How far the spines lean on towards the end angle */
  lean: number;
  long: number;
}

/** Slim triangles in rings. The outer ring goes down first, each next ring lies on the roots of the one before. */
function drawSpines(pen: Pen, rand: Rand, look: Look, color: string, density: number, coat: Coat) {
  const { ctx, pixel } = pen;
  const { x, y, rx, ry, from, to, lean, long } = coat;
  const small = pixel < 46;
  const rings = small ? 4 : 5 + Math.round(density * 3);
  const wide = small ? mix(0.15, 0.085, density) : mix(0.115, 0.055, density);
  const span = to - from;
  const whole = Math.abs(span) > 6;
  const dark = lerpColor(color, look.ink, 0.62);
  pen.flat(dark, (c) => {
    c.moveTo(x, y);
    c.ellipse(x, y, rx, ry, 0, from, to, span < 0);
  });
  for (let ring = 0; ring < rings; ring++) {
    const t = ring / (rings - 1);
    const s = mix(0.96, whole ? 0.1 : 0.16, t);
    const around = Math.abs(span) * Math.hypot(rx, ry) * 0.71 * s;
    const count = Math.max(whole ? 5 : 4, Math.round(around / (wide * 1.42)));
    const reach = long * mix(1, 0.78, t) * (small ? 1.15 : 1);
    const body: Dot[][] = [];
    const tips: Dot[][] = [];
    for (let i = 0; i < count; i++) {
      const own = (i + (ring % 2 ? 0.5 : 0) + (rand() - 0.5) * 0.3) / (whole ? count : count - 0.5);
      const angle = from + span * own;
      const heading = angle + Math.sign(span) * lean * (whole ? 1 : 1 - own * 0.45) + (rand() - 0.5) * 0.16;
      const [bx, by] = [x + Math.cos(angle) * rx * s, y + Math.sin(angle) * ry * s];
      const l = reach * (0.88 + rand() * 0.26);
      const [dx, dy] = [Math.cos(heading), Math.sin(heading)];
      const at = (f: number, side: number): Dot => [bx + dx * l * f - dy * wide * side * (1 - f), by + dy * l * f + dx * wide * side * (1 - f)];
      body.push([at(-0.25, -0.62), at(1, 0), at(-0.25, 0.62)]);
      tips.push([at(0.52, -0.62), at(1, 0), at(0.52, 0.62)]);
    }
    const draw = (shapes: readonly Dot[][]) => {
      ctx.beginPath();
      for (const shape of shapes) {
        ctx.moveTo(...shape[0]);
        ctx.lineTo(...shape[1]);
        ctx.lineTo(...shape[2]);
        ctx.closePath();
      }
    };
    draw(body);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = dark;
    ctx.lineWidth = Math.max(0.03, 1 / pixel);
    ctx.stroke();
    ctx.fillStyle = lerpColor(color, look.ink, 0.12 + 0.16 * (ring % 2));
    ctx.fill();
    draw(tips);
    ctx.fillStyle = lerpColor(look.tip, color, 0.08 + 0.14 * (ring % 2));
    ctx.fill();
  }
}

// ── Hedgehogs in a circle of radius 1, facing right ─────────────────────────

interface Hog {
  coat: string;
  density: number;
  /** Things stuck on the spines, 0 to 5 */
  stuck: number;
  rand: Rand;
}

const eye = (pen: Pen, look: Look, x: number, y: number, r: number, asleep: boolean) => {
  if (asleep) {
    pen.line(look.ink, r * 0.55, [x - r * 1.2, y - r * 0.1], [x, y + r * 0.7], [x + r * 1.2, y - r * 0.1]);
    return;
  }
  pen.disc(look.ink, x, y, r, r * 1.1);
  pen.disc(look.pale, x + r * 0.32, y - r * 0.4, r * 0.34);
};

function stick(pen: Pen, look: Look, hog: Hog, spots: readonly (readonly [number, number, number])[]) {
  const { ctx } = pen;
  const start = Math.floor(hog.rand() * spots.length);
  spots.forEach((_, i) => {
    const [x, y, turn] = spots[(start + i * 2) % spots.length];
    const [kind, tone, tilt, grow, shape] = rolls(hog.rand, 5);
    if (i >= hog.stuck) return;
    const size = 0.21 * (0.85 + grow * 0.35);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn + (tilt - 0.5) * 1.3);
    ctx.scale(size, size);
    const own = new Pen(ctx, look.ink, pen.pixel * size, 0.08);
    // The first thing is always a leaf, then fruit and mushrooms join in.
    if (i % 2 === 0 || kind < 0.25) {
      const color = pick(look.leafs, tone);
      LEAVES[Math.floor(shape * LEAVES.length)](own, color, lerpColor(color, contrastingColor(color, [look.pale, look.ink], 1.6), 0.55));
    } else if (kind < 0.62) drawApple(own, look, look.apple);
    else if (kind < 0.88) drawMushroom(own, look, pick(look.caps, tone));
    else drawAcorn(own, look);
    ctx.restore();
  });
}

function drawFoot(pen: Pen, color: string, x: number, y: number, lift = 0) {
  pen.limb(color, 0.13, [x - 0.02, y - 0.16], [x, y - lift], [x + 0.09, y - lift + 0.01]);
  pen.line(lerpColor(color, pen.ink, 0.6), 0.02, [x + 0.1, y - lift - 0.02], [x + 0.13, y - lift + 0.03]);
}

/** Pointed face with an upturned nose; the head joins the coat at its left end. */
function drawFace(pen: Pen, look: Look, asleep: boolean) {
  const skin = lerpColor(look.fur, look.ink, 0.12);
  pen.blob(look.fur, [[-0.3, -0.34], [-0.02, -0.36], [0.2, -0.2], [0.42, -0.06], [0.6, -0.04], [0.6, 0.08], [0.4, 0.17], [0.1, 0.26], [-0.2, 0.28], [-0.36, 0.05]]);
  pen.patch(lerpColor(look.fur, look.pale, 0.55), [[0.02, 0.04], [0.3, 0.04], [0.5, 0.08], [0.36, 0.16], [0.1, 0.23], [-0.08, 0.2]]);
  pen.disc(look.blush, 0.06, 0.08, 0.075, 0.055);
  pen.ball(look.ink, 0.6, -0.01, 0.068, 0.06, 0, 0.004);
  pen.disc(look.pale, 0.585, -0.03, 0.018);
  eye(pen, look, 0.17, -0.07, 0.05, asleep);
  pen.line(lerpColor(look.fur, look.ink, 0.7), 0.022, [0.52, 0.09], [0.42, 0.13], [0.33, 0.1]);
  pen.ball(skin, -0.13, -0.18, 0.115, 0.125, -0.3);
  pen.disc(look.blush, -0.12, -0.165, 0.06, 0.07, -0.3);
}

type Pose = (pen: Pen, look: Look, hog: Hog) => void;

const walking: Pose = (pen, look, hog) => {
  const { ctx } = pen;
  const far = lerpColor(look.fur, look.ink, 0.35);
  drawFoot(pen, far, -0.42, 0.72, 0.03);
  drawFoot(pen, far, 0.32, 0.72, 0.09);
  pen.blob(lerpColor(look.fur, look.ink, 0.1), [[-0.72, 0.28], [-0.2, 0.2], [0.4, 0.2], [0.44, 0.5], [0.1, 0.66], [-0.4, 0.66], [-0.7, 0.5]]);
  drawFoot(pen, look.fur, -0.58, 0.78);
  drawFoot(pen, look.fur, 0.14, 0.78);
  drawSpines(pen, hog.rand, look, hog.coat, hog.density, { x: -0.18, y: 0.38, rx: 0.62, ry: 0.72, from: -0.52, to: -Math.PI - 0.18, lean: 0.62, long: 0.36 });
  ctx.save();
  ctx.translate(0.46, 0.24);
  ctx.rotate(-0.05);
  drawFace(pen, look, false);
  ctx.restore();
  stick(pen, look, hog, [[-0.24, -0.42, -0.2], [-0.62, -0.08, -1], [0.08, -0.16, 0.4], [-0.3, 0.02, -0.5], [-0.72, 0.3, -1.4]]);
};

const sleeping: Pose = (pen, look, hog) => {
  const { ctx } = pen;
  const { rand } = hog;
  // A bed of leaves
  const bed = rolls(rand, 14);
  for (let i = 0; i < 7; i++) {
    const color = lerpColor(pick(look.leafs, bed[i]), look.ink, 0.12);
    ctx.save();
    ctx.translate(-0.78 + i * 0.26, 0.62 + (i % 2) * 0.08);
    ctx.rotate(-1.2 + i * 0.4 + bed[7 + i] * 0.6);
    ctx.scale(0.32, 0.32);
    LEAVES[(i * 3) % LEAVES.length](new Pen(ctx, look.ink, pen.pixel * 0.32, 0.06), color, lerpColor(color, look.ink, 0.4));
    ctx.restore();
  }
  pen.blob(lerpColor(look.fur, look.ink, 0.08), [[-0.7, 0.4], [0.1, 0.3], [0.62, 0.4], [0.6, 0.64], [0, 0.72], [-0.6, 0.66]]);
  drawSpines(pen, rand, look, hog.coat, hog.density, { x: -0.16, y: 0.52, rx: 0.66, ry: 0.66, from: -0.42, to: -Math.PI - 0.12, lean: 0.55, long: 0.36 });
  ctx.save();
  ctx.translate(0.4, 0.42);
  ctx.rotate(0.24);
  drawFace(pen, look, true);
  ctx.restore();
  pen.limb(look.fur, 0.12, [0.34, 0.66], [0.6, 0.7]);
  stick(pen, look, hog, [[-0.2, -0.18, 0], [-0.62, 0.14, -0.9], [0.14, 0.06, 0.4], [-0.3, 0.2, -0.3], [-0.74, 0.46, -1.3]]);
};

const rolled: Pose = (pen, look, hog) => {
  drawSpines(pen, hog.rand, look, hog.coat, hog.density, { x: 0, y: 0, rx: 0.66, ry: 0.66, from: -Math.PI / 2, to: -Math.PI / 2 - TAU, lean: 0.42, long: 0.36 });
  // Only the nose, two closed eyes and the feet look out.
  pen.blob(look.fur, [[-0.26, 0.2], [0, 0.1], [0.28, 0.2], [0.34, 0.4], [0.18, 0.58], [-0.14, 0.58], [-0.32, 0.42]]);
  pen.patch(lerpColor(look.fur, look.pale, 0.5), [[-0.12, 0.34], [0.02, 0.28], [0.16, 0.34], [0.12, 0.48], [0.02, 0.52], [-0.1, 0.48]]);
  eye(pen, look, -0.13, 0.3, 0.042, true);
  eye(pen, look, 0.15, 0.3, 0.042, true);
  pen.ball(look.ink, 0.01, 0.38, 0.06, 0.05, 0, 0.004);
  pen.disc(look.pale, -0.01, 0.362, 0.016);
  for (const side of [-1, 1]) pen.limb(lerpColor(look.fur, look.ink, 0.12), 0.11, [side * 0.24, 0.62], [side * 0.1, 0.56]);
  stick(pen, look, hog, [[-0.36, -0.4, -0.7], [0.34, -0.44, 0.7], [-0.62, 0.12, -1.6], [0.62, 0.1, 1.5], [0, -0.14, 0.1]]);
};

/** Sits up and holds something good. */
const sitting: Pose = (pen, look, hog) => {
  const { ctx } = pen;
  drawSpines(pen, hog.rand, look, hog.coat, hog.density, { x: 0, y: -0.02, rx: 0.62, ry: 0.62, from: Math.PI * 0.72, to: Math.PI * 2.28, lean: 0, long: 0.34 });
  for (const side of [-1, 1]) pen.ball(lerpColor(look.fur, look.ink, 0.12), side * 0.27, 0.82, 0.17, 0.095, side * 0.15);
  pen.blob(look.fur, [[-0.3, 0.08], [0.3, 0.08], [0.46, 0.44], [0.36, 0.78], [0, 0.88], [-0.36, 0.78], [-0.46, 0.44]]);
  pen.disc(lerpColor(look.fur, look.pale, 0.6), 0, 0.5, 0.28, 0.32);
  for (const side of [-1, 1]) {
    pen.ball(lerpColor(look.fur, look.ink, 0.12), side * 0.34, -0.3, 0.11, 0.12);
    pen.disc(look.blush, side * 0.34, -0.29, 0.06, 0.07);
  }
  // Heart-shaped face
  pen.blob(look.fur, [[0, -0.32], [0.16, -0.42], [0.36, -0.3], [0.4, -0.04], [0.24, 0.18], [0, 0.27], [-0.24, 0.18], [-0.4, -0.04], [-0.36, -0.3], [-0.16, -0.42]]);
  pen.patch(lerpColor(look.fur, look.pale, 0.6), [[0, -0.02], [0.17, 0.04], [0.14, 0.17], [0, 0.23], [-0.14, 0.17], [-0.17, 0.04]]);
  eye(pen, look, -0.17, -0.1, 0.055, false);
  eye(pen, look, 0.17, -0.1, 0.055, false);
  for (const side of [-1, 1]) pen.disc(look.blush, side * 0.27, 0.03, 0.06, 0.045);
  pen.ball(look.ink, 0, 0.035, 0.068, 0.055, 0, 0.004);
  pen.disc(look.pale, -0.02, 0.015, 0.018);
  pen.line(lerpColor(look.fur, look.ink, 0.7), 0.022, [-0.06, 0.135], [0, 0.16], [0.06, 0.135]);
  const [meal, tone] = rolls(hog.rand, 2);
  ctx.save();
  ctx.translate(0, 0.48);
  ctx.scale(0.23, 0.23);
  const own = new Pen(ctx, look.ink, pen.pixel * 0.23, 0.08);
  if (meal < 0.55) drawApple(own, look, look.apple);
  else if (meal < 0.8) drawMushroom(own, look, pick(look.caps, tone));
  else drawAcorn(own, look);
  ctx.restore();
  for (const side of [-1, 1]) pen.limb(lerpColor(look.fur, look.ink, 0.06), 0.11, [side * 0.38, 0.36], [side * 0.33, 0.54], [side * 0.18, 0.54]);
  stick(pen, look, hog, [[-0.5, -0.58, -0.7], [0.5, -0.56, 0.7], [0.02, -0.72, 0], [-0.76, -0.04, -1.5], [0.76, -0.06, 1.5]]);
};

/** On its back with all four feet in the air. */
const tumbled: Pose = (pen, look, hog) => {
  const { ctx } = pen;
  drawSpines(pen, hog.rand, look, hog.coat, hog.density, { x: 0, y: 0.1, rx: 0.64, ry: 0.56, from: -0.35, to: Math.PI + 0.35, lean: 0.12, long: 0.34 });
  pen.blob(look.fur, [[-0.6, 0.02], [-0.3, -0.18], [0.1, -0.22], [0.46, -0.12], [0.6, 0.08], [0.4, 0.34], [0, 0.42], [-0.44, 0.3]]);
  pen.disc(lerpColor(look.fur, look.pale, 0.6), -0.06, 0.08, 0.32, 0.2);
  for (const [x, lean] of [[-0.44, -0.1], [-0.2, 0.05], [0.14, -0.06], [0.34, 0.1]]) {
    pen.limb(lerpColor(look.fur, look.ink, 0.08), 0.11, [x, -0.06], [x + lean * 0.4, -0.24], [x + lean, -0.38]);
    pen.disc(look.blush, x + lean, -0.39, 0.035);
  }
  ctx.save();
  ctx.translate(0.5, 0.06);
  ctx.rotate(-0.42);
  ctx.scale(0.86, 0.86);
  drawFace(pen, look, true);
  ctx.restore();
  stick(pen, look, hog, [[-0.5, 0.56, 2.4], [0.04, 0.7, 3.1], [0.52, 0.54, 3.9], [-0.76, 0.2, 1.8], [0.3, 0.66, 3.4]]);
};

/** Under a heap of leaves, only the nose and the eyes look out. */
const hiding: Pose = (pen, look, hog) => {
  const { ctx } = pen;
  const { rand } = hog;
  drawSpines(pen, rand, look, hog.coat, hog.density, { x: -0.06, y: 0.34, rx: 0.5, ry: 0.62, from: -0.4, to: -Math.PI + 0.3, lean: 0.4, long: 0.32 });
  const heap = (from: number, count: number, y: number, spread: number) => {
    for (let i = 0; i < count; i++) {
      const [tone, turn, dy, grow] = rolls(rand, 4);
      const t = count === 1 ? 0.5 : i / (count - 1);
      const color = pick(look.leafs, tone);
      const size = 0.3 + grow * 0.09;
      ctx.save();
      ctx.translate((t * 2 - 1) * spread, y - Math.sin(t * Math.PI) * 0.22 + dy * 0.12);
      ctx.rotate((t - 0.5) * 2.6 + (turn - 0.5) * 1.8);
      ctx.scale(size, size);
      LEAVES[(from + i * 2) % LEAVES.length](new Pen(ctx, look.ink, pen.pixel * size, 0.06), color, lerpColor(color, contrastingColor(color, [look.pale, look.ink], 1.6), 0.5));
      ctx.restore();
    }
  };
  heap(1, 6, 0.42, 0.74);
  ctx.save();
  ctx.translate(0.3, 0.32);
  ctx.rotate(-0.1);
  drawFace(pen, look, false);
  ctx.restore();
  heap(0, 7, 0.76, 0.8);
};

const POSES: readonly Pose[] = [walking, sitting, rolled, sleeping, walking, hiding, tumbled, rolled];

// scheme-mode: semantic — ground from the background with muted leaves, coats and leaves from the strong colours, fur from the palest
export const hedgehogLeafRolls: PatternGenerator = {
  name: 'hedgehog-leaf-rolls',
  displayName: 'Hedgehog Leaf Rolls',
  description:
    'Hedgehogs in an autumn garden walk, roll into balls, sleep and nibble, with rings of slim pointed spines and leaves, apples and mushrooms stuck on their backs. Woodland animals, fall leaves, cute hedgehog.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hedgehogSize = getParam(options, paramDefs, 'hedgehogSize');
    const spines = getParam(options, paramDefs, 'spines');
    const leaves = getParam(options, paramDefs, 'leaves');
    // Motifs shrink more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.78 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.32, 0.56, 0.44].map((by) => lerpColor(ink, pale, by)) : strong;
    const earth = nearestHue(brights, 24);
    const gold = nearestHue(brights, 44);
    const green = nearestHue(withoutColor(brights, gold), 120);
    const red = nearestHue(brights, 5);
    const look: Look = {
      ink,
      pale,
      fur: lerpColor(lerpColor(earth, gold, 0.3), pale, 0.66),
      tip: lerpColor(pale, gold, 0.12),
      blush: lerpColor(red, pale, 0.4),
      leafs: brights,
      coats: brights.map((color) => lerpColor(color, ink, night ? 0.38 : 0.46)),
      apple: red,
      caps: withoutColor(brights, green),
      stem: lerpColor(earth, ink, 0.5),
      green,
      gold,
    };
    const ground = night ? lerpColor(ink, gold, 0.09) : lerpColor(bg, gold, 0.2);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, ink, size, rim));
      ctx.restore();
    };

    // Fallen leaves cover the ground in muted tones.
    // Where everything gets small, only the larger ones stay.
    const tiny = unit < 170;
    const litter = tossLayout(rand, { width, height, granularity, gap: -0.03, tiers: [{ radius: 0.095, jitter: 0.25, fill: 0.95 }, { radius: 0.06, jitter: 0.2, fill: tiny ? 0 : 0.8 }] });
    for (const { x, y, r, rotation, rand: own } of litter) {
      const [tone, shape, deep] = rolls(own, 3);
      const color = lerpColor(ground, pick(brights, tone), mix(night ? 0.16 : 0.16, night ? 0.32 : 0.36, deep));
      boxed(x, y, r, rotation, false, (pen) => LEAVES[Math.floor(shape * LEAVES.length)](pen, color, lerpColor(color, ground, 0.55)), 0);
    }

    const choice = forkRand(rand);
    const start = Math.floor(choice() * POSES.length);
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.205 * hedgehogSize, jitter: 0.08 },
        { radius: 0.115 * mix(1, hedgehogSize, 0.5), jitter: 0.12 },
        { radius: 0.05, jitter: 0.25, fill: mix(0.55, 1, leaves) * (tiny ? 0.4 : 1) },
      ],
    });
    // Neighbours differ: a hedgehog takes its pose from its place in the plane.
    const poseAt = (x: number, y: number) => {
      const [col, row] = [Math.round((x - width / 2) / unit / 0.43), Math.round((y - height / 2) / unit / 0.43)];
      return POSES[(((start + col * 3 + row * 5) % POSES.length) + POSES.length) % POSES.length];
    };
    const shadow = lerpColor(ground, ink, night ? 0.45 : 0.24);
    for (const { x, y, r, rotation, tier, rand: own } of items) {
      const [kind, tone, flip, tilt, shape] = rolls(own, 5);
      const lean = Math.sin(rotation) * 0.12;
      if (tier === 0 || (tier === 1 && kind < 0.42)) {
        const pose = tier === 0 ? poseAt(x, y) : [rolled, walking, sitting][Math.floor(shape * 3)];
        const hog: Hog = { coat: pick(look.coats, tone), density: spines, stuck: Math.round(leaves * (tier === 0 ? 5 : 3)), rand: own };
        boxed(x, y, r * 0.98, lean, flip < 0.5, (pen) => {
          pen.disc(shadow, 0, pose === rolled ? 0.76 : 0.82, 0.86, 0.15);
          pose(pen, look, hog);
        });
      } else if (tier === 1) {
        if (kind < 0.62) {
          boxed(x, y, r * 0.96, lean, flip < 0.5, (pen) => {
            pen.disc(shadow, 0.05, 0.86, 0.8, 0.16);
            const { ctx: c } = pen;
            for (const [dx, dy, size, at] of [[0.5, 0.2, 0.52, 0.3], [-0.3, -0.06, 0.8, 0]]) {
              c.save();
              c.translate(dx, dy);
              c.scale(size, size);
              drawMushroom(new Pen(c, ink, r * size, 0.03), look, pick(look.caps, (tone + at) % 1));
              c.restore();
            }
          });
        } else if (kind < 0.78) boxed(x, y, r * 0.72, lean * 2, flip < 0.5, (pen) => {
          pen.disc(shadow, 0.05, 0.84, 0.8, 0.16);
          drawApple(pen, look, tone < 0.6 ? red : green);
        }, 0.035);
        else {
          const color = pick(brights, tone);
          boxed(x, y, r * 0.9, rotation, false, (pen) => LEAVES[Math.floor(shape * LEAVES.length)](pen, color, lerpColor(color, contrastingColor(color, [pale, ink], 1.6), 0.5)), 0.035);
        }
      } else if (kind < 0.62) {
        const color = pick(brights, tone);
        boxed(x, y, r * 0.95, rotation, false, (pen) => LEAVES[Math.floor(shape * LEAVES.length)](pen, color, lerpColor(color, contrastingColor(color, [pale, ink], 1.6), 0.5)), 0.05);
      } else if (kind < 0.78) boxed(x, y, r * 0.75, (tilt - 0.5) * 3, false, (pen) => drawAcorn(pen, look), 0.06);
      else if (kind < 0.9) boxed(x, y, r * 0.8, (tilt - 0.5) * 1.4, false, (pen) => drawBerries(pen, look, red), 0.06);
      else boxed(x, y, r * 0.82, (tilt - 0.5) * 0.6, false, (pen) => drawMushroom(pen, look, pick(look.caps, tone)), 0.06);
    }
  },
};
