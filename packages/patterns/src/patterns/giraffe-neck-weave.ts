import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'neckWidth', label: 'Neck Width', min: 0.75, max: 1.12, step: 0.01, defaultValue: 1 },
  {
    type: 'select',
    key: 'weave',
    label: 'Weave',
    options: [
      { value: 0, label: 'One over, one under' },
      { value: 1, label: 'Two over, two under' },
      { value: 2, label: 'Three over, one under' },
    ],
    defaultValue: 0,
  },
  { type: 'slider', key: 'passengers', label: 'Birds and Monkeys', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two necks that run side by side, as a share of the canvas's short side */
const SPACING = 0.265;
/** Width of a neck as a share of the spacing */
const COVER = 0.6;
/** A neck passes this many crossings before its head comes out. */
const REACH = 8;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * The rhythms. `over` tells whether the neck that leans right lies on top at a
 * crossing with `sum = i + j`. A head comes out where its neck has just passed
 * over and would go under next: at `sum` equal to `right` or `left`, modulo 4.
 */
const RHYTHMS = [
  { over: (sum: number) => mod(sum, 2) === 0, right: 0, left: 5 },
  { over: (sum: number) => mod(sum, 4) < 2, right: 1, left: 3 },
  { over: (sum: number) => mod(sum, 4) < 3, right: 2, left: 7 },
] as const;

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
    readonly rim = 0.02,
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
    this.line(lerpColor(color, this.ink, 0.76), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

interface Look {
  ink: string;
  pale: string;
  green: string;
  blush: string;
  brights: string[];
}

interface Coat {
  skin: string;
  patch: string;
  /** 0 net, 1 leaves with teeth, 2 round spots, 3 rosettes with a pale heart */
  style: number;
  mane: string;
}

// ── Necks ───────────────────────────────────────────────────────────────────

/** A stretch of neck about one crossing. `at(t, v)`: `t` runs from -0.5 to 0.5 upwards, `v` from -1 to 1 across. */
interface Stretch {
  at: (t: number, v: number) => Dot;
  coat: Coat;
  /** Side of the mane, -1 or 1 */
  back: number;
  /** Where the stretch starts: later for the first one of a neck */
  from: number;
  /** Counts crossings along the neck, so rows of patches go on without a break */
  count: number;
  rand: Rand;
}

const edge = (ctx: Ctx, { at }: Stretch, from: number, to: number, v: number) => {
  for (let k = 0; k <= 5; k++) ctx.lineTo(...at(mix(from, to, k / 5), v));
};

function drawStretch(pen: Pen, look: Look, stretch: Stretch) {
  const { ctx, pixel } = pen;
  const { at, coat, back, from, count, rand } = stretch;
  const to = 0.52;
  const line = Math.max(0.0042, 0.8 / pixel);
  const hair = lerpColor(coat.mane, look.ink, 0.25);
  // Mane along the back
  ctx.beginPath();
  const hairs = 13;
  for (let k = 0; k < hairs; k++) {
    const t = mix(from, 0.5, (k + 0.5) / hairs);
    ctx.moveTo(...at(t - 0.05, back * 0.9));
    ctx.lineTo(...at(t - 0.05, back * 1.21));
    ctx.lineTo(...at(t + 0.05, back * 0.9));
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = line * 1.2;
  ctx.strokeStyle = lerpColor(hair, look.ink, 0.6);
  ctx.stroke();
  ctx.fillStyle = hair;
  ctx.fill();

  ctx.beginPath();
  edge(ctx, stretch, from, to, -1);
  edge(ctx, stretch, to, from, 1);
  ctx.closePath();
  ctx.fillStyle = coat.skin;
  ctx.fill();

  // Patches keep inside their stretch, so nothing is cut at a crossing.
  const rows = 3;
  const shapes: Dot[][] = [];
  for (let row = 0; row < rows; row++) {
    const odd = mod(count * rows + row, 2) === 1;
    const centre = (row + 0.5) / rows - 0.5;
    for (const v0 of odd ? [-1.02, 0, 1.02] : [-0.52, 0.52]) {
      const [a, b, grow, spin] = rolls(rand, 4);
      const [tc, vc] = [centre + (a - 0.5) * 0.05, v0 + (b - 0.5) * 0.16];
      const [ht, hv] = coat.style === 0 ? [0.158, 0.47] : coat.style === 1 ? [0.18, 0.5] : [0.125, 0.36];
      const corners = coat.style === 1 ? 12 : coat.style === 0 ? 6 : 7;
      const shape = Array.from({ length: corners }, (_, i): Dot => {
        const angle = ((i + spin * 0.5) / corners) * TAU;
        const bump = coat.style === 1 ? (i % 2 ? 0.55 : 0.86 + 0.3 * Math.sin(i * 1.9 + grow * 11)) : 0.9 + 0.16 * Math.sin(i * 2.7 + grow * 9);
        const square = coat.style === 0 ? 1.12 : 1;
        const t = clamp(tc + clamp(Math.sin(angle) * square, -0.9, 0.9) * ht * bump, from, 0.485);
        return at(t, clamp(vc + clamp(Math.cos(angle) * square, -1, 1) * hv * bump, -0.97, 0.97));
      });
      if (tc > from) shapes.push(shape);
    }
  }
  const paint = (color: string, shrink: number) => {
    ctx.beginPath();
    for (const shape of shapes) {
      const [x, y] = [shape.reduce((sum, p) => sum + p[0], 0) / shape.length, shape.reduce((sum, p) => sum + p[1], 0) / shape.length];
      const points = shape.map((p): Dot => [mix(p[0], x, shrink), mix(p[1], y, shrink)]);
      if (coat.style >= 2) through(ctx, points, true);
      else {
        points.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)));
        ctx.closePath();
      }
    }
    ctx.fillStyle = color;
    ctx.fill();
  };
  paint(coat.patch, 0);
  if (coat.style === 3) paint(lerpColor(coat.patch, coat.skin, 0.62), 0.52);
  if (coat.style === 0 && pixel > 200) paint(lerpColor(coat.patch, look.ink, 0.12), 0.45);

  // The side away from the light, then both edges
  ctx.beginPath();
  edge(ctx, stretch, from, to, 0.52);
  edge(ctx, stretch, to, from, 1);
  ctx.closePath();
  ctx.fillStyle = withAlpha(look.ink, 0.13);
  ctx.fill();
  ctx.lineCap = 'butt';
  ctx.lineWidth = line * 1.5;
  ctx.strokeStyle = lerpColor(coat.patch, look.ink, 0.72);
  for (const v of [-1, 1]) {
    ctx.beginPath();
    edge(ctx, stretch, from, to, v);
    ctx.stroke();
  }
}

/** Shadow that a neck throws on the one below it */
function drawShade(pen: Pen, look: Look, stretch: Stretch) {
  const { ctx } = pen;
  for (const [wide, dark] of [[1.36, 0.14], [1.18, 0.2]]) {
    ctx.beginPath();
    edge(ctx, stretch, -0.5, 0.5, -wide);
    edge(ctx, stretch, 0.5, -0.5, wide);
    ctx.closePath();
    ctx.fillStyle = withAlpha(look.ink, dark);
    ctx.fill();
  }
}

// ── Heads. The neck comes from below and is one unit wide at (0, 0.45). ─────

function drawEye(pen: Pen, look: Look, x: number, y: number, r: number, mood: number, lash: number) {
  if (mood === 2) {
    pen.line(look.ink, r * 0.3, [x - r, y], [x, y + r * 0.55], [x + r, y]);
    for (const k of [-0.7, 0, 0.7]) pen.line(look.ink, r * 0.2, [x + k * r, y + r * 0.4], [x + k * r * 1.5, y + r * 0.95]);
    return;
  }
  pen.ball(look.pale, x, y, r, r * 1.12, 0, r * 0.12);
  const small = mood === 1 ? 0.52 : 0.76;
  pen.disc(look.ink, x + (mood === 1 ? 0 : lash * r * 0.14), y + r * 0.05, r * small, r * small * 1.1);
  pen.disc(look.pale, x + r * 0.24, y - r * 0.28, r * 0.24);
  if (mood === 1) return;
  // Heavy lid with long lashes
  pen.form(lerpColor(look.ink, look.pale, 0.08), (c) => {
    c.ellipse(x, y, r * 1.06, r * 1.18, 0, Math.PI * 1.08, Math.PI * 1.92);
    c.closePath();
  }, 0);
  for (const k of [0, 1, 2]) {
    const angle = -Math.PI / 2 + lash * (0.55 + k * 0.38);
    pen.line(look.ink, r * 0.2, [x + Math.cos(angle) * r, y + Math.sin(angle) * r * 1.1], [x + Math.cos(angle) * r * 1.5, y + Math.sin(angle) * r * 1.55]);
  }
}

const horns = (pen: Pen, coat: Coat, spots: readonly (readonly [number, number, number])[]) => {
  for (const [x, y, lean] of spots) {
    pen.limb(coat.skin, 0.13, [x, y], [x + lean * 0.5, y - 0.2], [x + lean, y - 0.38]);
    pen.ball(coat.mane, x + lean, y - 0.42, 0.115, 0.1);
  }
};
const ear = (pen: Pen, look: Look, coat: Coat, x: number, y: number, side: number, lift: number) => {
  pen.blob(coat.skin, [[x, y + 0.08], [x + side * 0.24, y - 0.1 - lift * 0.4], [x + side * 0.5, y - 0.08 - lift], [x + side * 0.34, y + 0.1 - lift * 0.4], [x + side * 0.08, y + 0.16]]);
  pen.blob(look.blush, [[x + side * 0.08, y + 0.07], [x + side * 0.24, y - 0.04 - lift * 0.4], [x + side * 0.4, y - 0.05 - lift * 0.86], [x + side * 0.28, y + 0.06 - lift * 0.4]], 0);
};

function drawSprig(pen: Pen, look: Look, x: number, y: number, turn: number, size: number, leaves = 3) {
  pen.at(x, y, size, (p) => {
    p.line(lerpColor(look.green, look.ink, 0.4), 0.07, [-0.3, 0], [0.3, -0.04], [1, 0]);
    for (let i = 0; i < leaves; i++) {
      const at = 0.15 + (i / leaves) * 0.9;
      for (const side of [-1, 1]) p.ball(lerpColor(look.green, side > 0 ? look.ink : look.pale, 0.12), at + 0.12, side * 0.17, 0.24, 0.11, side * 0.62, 0.03);
    }
    p.ball(look.green, 1.12, 0, 0.24, 0.11, 0, 0.03);
  }, turn, false, 0.03);
}

/** Looks to the right. `mood`: 0 chews, 1 is surprised, 2 is asleep, 3 puts out a long tongue */
function drawProfile(pen: Pen, look: Look, coat: Coat, mood: number) {
  const { skin, patch, mane } = coat;
  const muzzle = lerpColor(skin, look.pale, 0.55);
  ear(pen, look, coat, -0.3, -0.5, -1, 0.14);
  horns(pen, coat, [[0.06, -0.72, 0.1]]);
  if (mood === 3) {
    const tongue = lerpColor(look.blush, look.ink, 0.3);
    pen.limb(tongue, 0.13, [1.0, 0.12], [1.3, 0.22], [1.5, 0.08], [1.46, -0.16], [1.3, -0.2]);
  }
  // Open below, so the head runs into the neck without a seam.
  const { ctx } = pen;
  ctx.beginPath();
  ctx.moveTo(-0.46, 0.5);
  ctx.bezierCurveTo(-0.5, 0.2, -0.58, -0.2, -0.4, -0.54);
  ctx.bezierCurveTo(-0.26, -0.82, 0.14, -0.86, 0.36, -0.66);
  ctx.bezierCurveTo(0.6, -0.46, 0.86, -0.36, 1.1, -0.22);
  ctx.bezierCurveTo(1.32, -0.08, 1.28, 0.2, 1.06, 0.24);
  ctx.bezierCurveTo(0.8, 0.28, 0.62, 0.2, 0.5, 0.28);
  ctx.quadraticCurveTo(0.44, 0.33, 0.43, 0.4);
  ctx.lineCap = 'butt';
  ctx.lineWidth = 2 * Math.max(pen.rim, 0.6 / pen.pixel);
  ctx.strokeStyle = lerpColor(skin, look.ink, 0.76);
  ctx.stroke();
  ctx.lineTo(0.38, 0.62);
  ctx.lineTo(-0.38, 0.62);
  ctx.fillStyle = skin;
  ctx.fill();
  pen.blob(muzzle, [[0.76, -0.32], [1.08, -0.2], [1.24, -0.02], [1.18, 0.17], [1.0, 0.22], [0.76, 0.22], [0.64, -0.02]], 0);
  for (const [x, y, rx, ry, turn] of [[-0.26, 0.02, 0.15, 0.18, 0.2], [0.04, 0.24, 0.14, 0.13, 0.4], [-0.2, 0.42, 0.18, 0.11, 0], [0.24, 0.5, 0.13, 0.09, 0.2], [0.42, 0.04, 0.1, 0.09, 0]]) pen.disc(patch, x, y, rx, ry, turn);
  horns(pen, coat, [[-0.12, -0.7, -0.02]]);
  pen.form(mane, (c) => {
    c.moveTo(-0.5, 0.5);
    for (let i = 0; i < 7; i++) {
      c.lineTo(-0.66 + i * 0.028, 0.4 - i * 0.145);
      c.lineTo(-0.52 + i * 0.03, 0.4 - i * 0.145);
    }
    c.closePath();
  }, 0.012);
  drawEye(pen, look, 0.24, -0.3, 0.19, mood, 1);
  pen.disc(lerpColor(skin, look.ink, 0.72), 1.08, -0.08, 0.05, 0.036, 0.6);
  if (mood === 1) pen.ball(lerpColor(look.blush, look.ink, 0.55), 1.02, 0.14, 0.1, 0.085, 0, 0.02);
  else pen.line(lerpColor(skin, look.ink, 0.7), 0.035, [1.18, 0.08], [0.98, 0.12], [0.8, 0.08], [0.72, 0.0]);
  pen.disc(look.blush, 0.56, -0.06, 0.1, 0.07);
  if (mood === 0) {
    drawSprig(pen, look, 1.12, 0.12, 0.5, 0.42);
    drawSprig(pen, look, 1.1, 0.1, -0.35, 0.36, 2);
  }
}

/** Looks at us */
function drawFront(pen: Pen, look: Look, coat: Coat, mood: number) {
  const { skin, patch } = coat;
  for (const side of [-1, 1]) ear(pen, look, coat, side * 0.42, -0.42, side, 0.02);
  horns(pen, coat, [[-0.18, -0.74, -0.06], [0.18, -0.74, 0.06]]);
  pen.form(skin, (c) => c.rect(-0.46, 0.2, 0.92, 0.5));
  pen.form(skin, (c) => c.rect(-0.46, 0.4, 0.92, 0.34), 0);
  pen.disc(patch, -0.3, 0.62, 0.13, 0.09);
  pen.disc(patch, 0.32, 0.56, 0.11, 0.1);
  pen.form(lerpColor(skin, look.ink, 0.18), (c) => c.ellipse(0, 0.5, 0.42, 0.14, 0, 0, TAU), 0);
  pen.form(skin, (c) => {
    c.moveTo(0, -0.84);
    c.bezierCurveTo(0.42, -0.84, 0.58, -0.52, 0.5, -0.22);
    c.bezierCurveTo(0.44, 0.02, 0.4, 0.1, 0.42, 0.26);
    c.bezierCurveTo(0.44, 0.58, 0.2, 0.62, 0, 0.62);
    c.bezierCurveTo(-0.2, 0.62, -0.44, 0.58, -0.42, 0.26);
    c.bezierCurveTo(-0.4, 0.1, -0.44, 0.02, -0.5, -0.22);
    c.bezierCurveTo(-0.58, -0.52, -0.42, -0.84, 0, -0.84);
  });
  pen.blob(patch, [[0, -0.8], [0.12, -0.6], [0.07, -0.36], [0, -0.28], [-0.07, -0.36], [-0.12, -0.6]], 0);
  for (const side of [-1, 1]) pen.disc(patch, side * 0.33, -0.02, 0.07, 0.09, side * 0.3);
  pen.disc(lerpColor(skin, look.pale, 0.55), 0, 0.34, 0.38, 0.25);
  for (const side of [-1, 1]) {
    drawEye(pen, look, side * 0.31, -0.32, mood === 1 ? 0.2 : 0.18, mood, side);
    pen.disc(lerpColor(skin, look.ink, 0.72), side * 0.14, 0.22, 0.04, 0.055, side * 0.4);
    pen.disc(look.blush, side * 0.27, 0.2, 0.08, 0.055);
  }
  if (mood === 1) pen.ball(lerpColor(look.blush, look.ink, 0.55), 0, 0.42, 0.095, 0.115, 0, 0.02);
  else if (mood === 0) {
    drawSprig(pen, look, 0.12, 0.42, 0.25, 0.44);
    drawSprig(pen, look, -0.12, 0.42, Math.PI - 0.35, 0.36, 2);
    pen.line(lerpColor(skin, look.ink, 0.7), 0.04, [-0.2, 0.38], [-0.04, 0.45], [0.2, 0.4]);
  } else pen.line(lerpColor(skin, look.ink, 0.7), 0.035, [-0.16, 0.38], [0, 0.46], [0.16, 0.38]);
}

/** Wraps the neck below the head; one unit is the width of the neck. */
function drawScarf(pen: Pen, color: string, stripe: string, roll: number) {
  const tail = (x: number, long: number, lean: number) => {
    pen.form(color, (c) => {
      c.moveTo(x - 0.15, 0);
      c.lineTo(x - 0.17 + lean, long);
      c.lineTo(x + 0.19 + lean, long + 0.02);
      c.lineTo(x + 0.15, 0);
      c.closePath();
    });
    for (const t of [0.4, 0.72]) pen.line(stripe, 0.075, [x - 0.12 + lean * t, long * t], [x + 0.13 + lean * t, long * t + 0.01]);
    for (const k of [-1, 0, 1]) pen.line(color, 0.05, [x + 0.01 + lean + k * 0.11, long], [x + 0.01 + lean * 1.1 + k * 0.12, long + 0.13]);
  };
  tail(0.26, 0.74, 0.1 + roll * 0.12);
  tail(0.1, 0.56, -0.12);
  pen.form(color, (c) => {
    c.moveTo(-0.62, -0.17);
    c.quadraticCurveTo(0, 0.06, 0.62, -0.17);
    c.quadraticCurveTo(0.72, 0.02, 0.6, 0.16);
    c.quadraticCurveTo(0, 0.4, -0.6, 0.16);
    c.quadraticCurveTo(-0.72, 0.02, -0.62, -0.17);
  });
  for (const x of [-0.42, -0.14, 0.14, 0.42]) pen.line(stripe, 0.075, [x * 1.02, -0.08 + (0.42 - Math.abs(x)) * 0.16], [x * 0.98, 0.16 + (0.42 - Math.abs(x)) * 0.18]);
  pen.ball(color, 0.2, 0.08, 0.17, 0.16);
}

// ── Passengers. They stand on y = 0 and are about one unit tall. ────────────

function drawBird(pen: Pen, look: Look, body: string, wing: string, beak: string) {
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.2], [x, 0], [x + 0.08, 0.01]);
  pen.blob(wing, [[-0.36, -0.4], [-0.78, -0.14], [-0.72, -0.02], [-0.3, -0.2]]);
  pen.form(body, (c) => {
    c.moveTo(-0.42, -0.36);
    c.bezierCurveTo(-0.36, -0.02, 0.34, -0.02, 0.4, -0.44);
    c.bezierCurveTo(0.42, -0.6, 0.5, -0.66, 0.46, -0.8);
    c.bezierCurveTo(0.38, -1.06, -0.02, -1.04, -0.04, -0.76);
    c.bezierCurveTo(-0.06, -0.56, -0.36, -0.6, -0.42, -0.36);
  });
  pen.disc(lerpColor(body, look.pale, 0.55), 0.16, -0.32, 0.18, 0.17);
  pen.blob(wing, [[-0.46, -0.42], [-0.2, -0.56], [0.08, -0.44], [0.0, -0.24], [-0.24, -0.16], [-0.62, -0.2]]);
  pen.form(beak, (c) => {
    c.moveTo(0.44, -0.86);
    c.lineTo(0.78, -0.76);
    c.lineTo(0.45, -0.66);
    c.closePath();
  });
  pen.disc(look.pale, 0.24, -0.8, 0.1);
  pen.disc(look.ink, 0.26, -0.8, 0.065);
  pen.disc(look.pale, 0.285, -0.825, 0.022);
}

function drawMonkey(pen: Pen, look: Look, fur: string, face: string, roll: number) {
  // The tail winds down over the neck.
  pen.limb(fur, 0.09, [-0.2, -0.1], [-0.46, 0.1], [-0.4, 0.42], [-0.18, 0.44], [-0.2, 0.26]);
  for (const side of [-1, 1]) pen.limb(fur, 0.15, [side * 0.12, -0.16], [side * 0.32, -0.24], [side * 0.3, 0.02]);
  pen.blob(fur, [[-0.2, -0.5], [0.2, -0.5], [0.28, -0.2], [0.18, 0], [-0.18, 0], [-0.28, -0.2]]);
  pen.disc(face, 0, -0.2, 0.15, 0.17);
  const wave = roll < 0.5;
  pen.limb(fur, 0.12, [0.18, -0.44], [0.42, -0.5], wave ? [0.5, -0.82] : [0.3, -0.24]);
  pen.limb(fur, 0.12, [-0.18, -0.44], [-0.38, -0.32], [-0.16, -0.22]);
  if (!wave) {
    pen.at(0.26, -0.26, 0.3, (p) => {
      p.blob(look.brights[0], [[-0.5, -0.5], [0, -0.2], [0.5, -0.5], [0.4, 0.2], [0, 0.5], [-0.4, 0.2]]);
    });
  } else pen.ball(face, 0.5, -0.86, 0.07);
  for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.29, -0.78, 0.13);
    pen.disc(face, side * 0.29, -0.78, 0.075);
  }
  pen.ball(fur, 0, -0.78, 0.29, 0.27);
  pen.form(face, (c) => {
    c.ellipse(-0.09, -0.82, 0.12, 0.13, 0, 0, TAU);
    c.ellipse(0.09, -0.82, 0.12, 0.13, 0, 0, TAU);
    c.ellipse(0, -0.68, 0.19, 0.13, 0, 0, TAU);
  }, 0);
  for (const side of [-1, 1]) {
    pen.disc(look.ink, side * 0.09, -0.82, 0.05, 0.058);
    pen.disc(look.pale, side * 0.09 + 0.015, -0.84, 0.017);
  }
  pen.line(look.ink, 0.03, [-0.08, -0.66], [0, -0.62], [0.08, -0.66]);
  pen.line(fur, 0.05, [-0.04, -1.03], [0, -1.12], [0.06, -1.08]);
}

function drawButterfly(pen: Pen, look: Look, color: string, other: string) {
  for (const side of [-1, 1]) {
    pen.ball(color, side * 0.3, -0.62, 0.3, 0.24, side * -0.6);
    pen.ball(other, side * 0.22, -0.3, 0.2, 0.17, side * 0.5);
    pen.disc(lerpColor(color, look.pale, 0.6), side * 0.34, -0.66, 0.1);
  }
  pen.limb(look.ink, 0.07, [0, -0.72], [0, -0.2]);
}

// scheme-mode: semantic — ground from the background, one pale skin and one strong patch colour per giraffe
export const giraffeNeckWeave: PatternGenerator = {
  name: 'giraffe-neck-weave',
  displayName: 'Giraffe Neck Weave',
  description:
    'Long giraffe necks weave over and under each other like cloth, in three rhythms and four kinds of patches, with heads that chew leaves, sleep or look surprised, scarves, birds and monkeys. Safari, animal, basket weave.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const neckWidth = getParam(options, paramDefs, 'neckWidth');
    const rhythm = RHYTHMS[getParam(options, paramDefs, 'weave')];
    const passengers = getParam(options, paramDefs, 'passengers');
    // Necks get thinner more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.66 * getOversampleScale(options);
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.12, 0.42, 0.62].map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const green = nearestHue(brights, 125);
    const look: Look = { ink, pale, green, blush: lerpColor(nearestHue(brights, 5), pale, 0.35), brights };
    const [firstCoat, a, b, c, d, slideI, slideJ] = rolls(place(0), 7);

    const ground = lerpColor(bg, green, night ? 0.2 : 0.3);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.004);
    const visible = pictureTest({ width, height }, { unit });

    // The cloth: `i` counts to the upper left, `j` to the upper right. It sways a little, so no neck is straight.
    const lean = 0.74;
    const [sx, sy] = [SPACING * Math.sin(lean), SPACING * Math.cos(lean)];
    const spot = (i: number, j: number): Dot => {
      const x = (j + slideJ - i - slideI) * sx;
      const y = -(i + slideI + j + slideJ) * sy;
      return [
        x + 0.07 * Math.sin(y * 3.1 + a * TAU) + 0.024 * Math.sin(y * 6.7 + b * TAU),
        y + 0.06 * Math.sin(x * 2.7 + c * TAU) + 0.02 * Math.sin(x * 6.1 + d * TAU),
      ];
    };
    const half = (SPACING * COVER * neckWidth) / 2;
    const ribbon = (at: (t: number) => Dot, slim: (t: number) => number) => (t: number, v: number): Dot => {
      const [x, y] = at(t);
      const [p, q] = [at(t - 0.04), at(t + 0.04)];
      const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const w = half * slim(t) * v;
      return [x - ((q[1] - p[1]) / long) * w, y + ((q[0] - p[0]) / long) * w];
    };

    const coats: Coat[] = brights.flatMap((patch, k) => {
      const deep = contrastRatio(patch, pale) < 1.7 ? lerpColor(patch, ink, 0.3) : patch;
      return [0, 1].map((variant) => ({
        skin: lerpColor(pale, variant ? brights[(k + 1) % brights.length] : patch, variant ? 0.26 : 0.16),
        patch: deep,
        style: (k + variant * 2) % 4,
        mane: lerpColor(deep, ink, 0.45),
      }));
    });
    const giraffe = (family: number, strand: number, neck: number) => {
      const [coatRoll, face, moodRoll, scarf, scarfTone, flip] = rolls(place(1, family, strand, neck), 6);
      const coat = coats[mod(Math.floor(firstCoat * coats.length) + strand * 3 + family * 5 + neck * 2 + Math.floor(coatRoll * 2), coats.length)];
      return { coat, front: face < 0.36, mood: Math.floor(moodRoll * 4), scarf: scarf < 0.5, scarfTone, right: family === 0 ? flip < 0.72 : flip < 0.28 };
    };

    const span = Math.hypot(width, height) / unit / 2;
    const cells: Dot[] = [];
    const reach = Math.ceil((height / unit / 2 + 0.3) / sy + (width / unit / 2 + 0.3) / sx) + 2;
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        const [x, y] = spot(i, j);
        if (Math.abs(x) < span + 1 && visible(x, y, SPACING * 1.9)) cells.push([i, j]);
      }
    }

    // Leaves of a tree behind the cloth
    for (const [i, j] of cells) {
      const [x, y] = spot(i + 0.5, j + 0.5);
      const [turn, grow] = rolls(place(2, i, j), 2);
      drawSprig(pen, { ...look, green: lerpColor(ground, green, night ? 0.5 : 0.75), ink: lerpColor(ground, ink, 0.6) }, x, y, turn * TAU, SPACING * (0.32 + grow * 0.12));
    }

    const heads: { y: number; draw: () => void }[] = [];
    const extras: { y: number; draw: () => void }[] = [];
    for (const [i, j] of cells) {
      const stretches = [0, 1].map((family): Stretch & { step: number; neck: number } => {
        // Place of this crossing along its neck: 0 hides the start, REACH - 1 is the last one before the head.
        const headAt = family === 0 ? 3 * i + rhythm.right : 3 * (j - rhythm.left);
        const along = (family === 0 ? j : i) - headAt - 1;
        const step = mod(along, REACH);
        const neck = Math.floor(along / REACH);
        const strand = family === 0 ? i : j;
        const { coat, right } = giraffe(family, strand, neck);
        const centre = (t: number) => (family === 0 ? spot(i, j + t) : spot(i + t, j));
        return {
          at: ribbon(centre, (t) => mix(1.05, 0.88, (step + t + 0.5) / REACH)),
          coat,
          back: right ? -1 : 1,
          from: step === 0 ? -0.2 : -0.52,
          count: step,
          rand: place(3, family, i, j),
          step,
          neck,
        };
      });
      const top = rhythm.over(i + j) ? 0 : 1;
      drawStretch(pen, look, stretches[1 - top]);
      drawShade(pen, look, stretches[top]);
      drawStretch(pen, look, stretches[top]);

      stretches.forEach(({ step, neck, at }, family) => {
        if (step !== REACH - 1) return;
        const { coat, front, mood, scarf, scarfTone, right } = giraffe(family, family === 0 ? i : j, neck);
        const [x, y] = at(0.62, 0);
        const [bx, by] = at(0.3, 0);
        const way = Math.atan2(x - bx, by - y);
        const size = half * 2 * 1.14;
        heads.push({
          y,
          draw: () => {
            pen.at(x, y, size, (p) => (front ? drawFront : drawProfile)(p, look, coat, front && mood === 3 ? 1 : mood), way * (front ? 0.62 : 0.5), !right, 0.02);
            if (scarf) {
              const color = contrastingColor(coat.skin, [pick(withoutColor(brights, coat.patch), scarfTone), ink], 1.35);
              const [nx, ny] = at(0.2, 0);
              pen.at(nx, ny, size, (p) => drawScarf(p, color, contrastingColor(color, [pale, ink], 1.5), scarfTone), way * 0.85, !right, 0.02);
            }
          },
        });
      });

      // Birds and monkeys sit where two necks cross, away from the heads.
      const [come, kind, tone, second, flip, roll] = rolls(place(4, i, j), 6);
      if (come < passengers * 0.55 && stretches.every(({ step }) => step > 1 && step < REACH - 2)) {
        const [x, y] = stretches[top].at(0, 0);
        const under = stretches[top].coat;
        const color = contrastingColor(under.skin, [pick(withoutColor(brights, under.patch), tone), ink], 1.4);
        const other = contrastingColor(color, [pick(withoutColor(brights, color), second), pale, ink], 1.3);
        extras.push({
          y,
          draw: () => {
            if (kind < 0.5) pen.at(x, y + 0.012, SPACING * 0.44, (p) => drawBird(p, look, color, other, contrastingColor(color, [nearestHue(brights, 40), pale, ink], 1.4)), 0, flip < 0.5, 0.025);
            else if (kind < 0.86) {
              const fur = lerpColor(nearestHue(brights, 24), ink, 0.42);
              pen.at(x, y + 0.03, SPACING * 0.56, (p) => drawMonkey(p, look, fur, lerpColor(nearestHue(brights, 24), pale, 0.68), roll), 0, flip < 0.5, 0.022);
            } else pen.at(x, y + 0.02, SPACING * 0.42, (p) => drawButterfly(p, look, color, other), (roll - 0.5) * 0.8, false, 0.03);
          },
        });
      }
    }
    for (const { draw } of extras.sort((p, q) => p.y - q.y)) draw();
    for (const { draw } of heads.sort((p, q) => p.y - q.y)) draw();
    ctx.restore();
  },
};
