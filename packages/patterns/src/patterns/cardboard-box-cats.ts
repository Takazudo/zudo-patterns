import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.5, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'wear', label: 'Wear (new to scratched)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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

const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  ink: string;
  pale: string;
  blush: string;
  eyes: string[];
  brights: string[];
}

// ── Cats ────────────────────────────────────────────────────────────────────

type Pelt = 'plain' | 'tabby' | 'patches' | 'tuxedo' | 'points' | 'spots' | 'van';

interface Fur {
  pelt: Pelt;
  base: string;
  mark: string;
  /** Second colour of a patchwork coat */
  other: string;
  white: string;
  eye: string;
  /** Moves patches around */
  seed: number;
}

type Mood = 'open' | 'asleep' | 'sly' | 'wide';

const clipped = (ctx: Ctx, trace: () => void, draw: () => void) => {
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
  draw();
  ctx.restore();
};

/** A furry shape with the markings of its cat. The box (x, y, rx, ry) tells where the markings go. */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x, y, rx, ry]: readonly [number, number, number, number], belly = false) {
  const { ctx } = pen;
  pen.blob(fur.base, points);
  if (fur.pelt === 'plain' || fur.pelt === 'points' || fur.pelt === 'van') return;
  clipped(
    ctx,
    () => through(ctx, points, true),
    () => {
      if (fur.pelt === 'tabby') {
        for (let i = -3; i <= 3; i++) pen.line(fur.mark, rx * 0.12, [x + i * rx * 0.3, y - ry * 1.1], [x + i * rx * 0.33 + rx * 0.05, y - ry * 0.5], [x + i * rx * 0.31, y + ry * 0.02]);
        for (const side of [-1, 1]) for (const t of [0.15, 0.5]) pen.line(fur.mark, rx * 0.11, [x + side * rx * 1.05, y + ry * t], [x + side * rx * 0.62, y + ry * (t + 0.1)]);
      } else if (fur.pelt === 'patches') {
        const s = fur.seed;
        pen.disc(fur.mark, x - rx * mix(0.3, 0.7, s), y - ry * 0.6, rx * 0.42, ry * 0.55, 0.4);
        pen.disc(fur.other, x + rx * mix(0.25, 0.65, 1 - s), y - ry * mix(0.1, 0.5, s), rx * 0.36, ry * 0.5, -0.3);
        pen.disc(fur.mark, x + rx * 0.1, y + ry * 0.75, rx * 0.3, ry * 0.3);
      } else if (fur.pelt === 'spots') {
        for (let i = 0; i < 14; i++) {
          const a = i * 2.4 + fur.seed * 6;
          const far = Math.sqrt((i + 0.5) / 14);
          pen.disc(fur.mark, x + Math.cos(a) * far * rx, y + Math.sin(a) * far * ry, rx * 0.09, rx * 0.075, a);
        }
      }
      if (belly && (fur.pelt === 'tuxedo' || fur.pelt === 'patches')) pen.disc(fur.white, x, y + ry * 0.65, rx * 0.42, ry * 0.75);
    },
  );
}

/** Head from the front, about 1.1 wide and 1 high, centre at (0, 0). */
function drawHead(pen0: Pen, look: Look, fur: Fur, x: number, y: number, size: number, turn: number, mood: Mood, gaze = 0) {
  const { ctx } = pen0;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const pen = new Pen(ctx, look.ink, pen0.pixel * size, pen0.rim / size);
  const earColor = fur.pelt === 'points' || fur.pelt === 'van' ? fur.mark : fur.base;
  for (const side of [-1, 1]) {
    const color = fur.pelt === 'patches' ? (side < 0 ? fur.mark : fur.other) : earColor;
    pen.blob(color, [[side * 0.1, -0.32], [side * 0.3, -0.56], [side * 0.43, -0.7], [side * 0.47, -0.66], [side * 0.5, -0.42], [side * 0.5, -0.1], [side * 0.3, -0.1]]);
    pen.patch(lerpColor(look.blush, color, 0.2), [[side * 0.25, -0.36], [side * 0.41, -0.58], [side * 0.43, -0.3]]);
  }
  const skull: Dot[] = [[0, -0.39], [0.26, -0.36], [0.47, -0.16], [0.52, 0.08], [0.4, 0.3], [0.16, 0.4], [0, 0.41], [-0.16, 0.4], [-0.4, 0.3], [-0.52, 0.08], [-0.47, -0.16], [-0.26, -0.36]];
  pen.blob(fur.base, skull);
  const muzzle = fur.pelt === 'plain' || fur.pelt === 'van' ? lerpColor(fur.base, look.pale, 0.35) : fur.pelt === 'points' ? fur.mark : fur.white;
  clipped(
    ctx,
    () => through(ctx, skull, true),
    () => {
      if (fur.pelt === 'patches') {
        pen.disc(fur.mark, -0.42, -0.3, 0.34, 0.36, 0.4);
        pen.disc(fur.other, 0.44, -0.34, 0.3, 0.32, -0.4);
      } else if (fur.pelt === 'points') pen.disc(fur.mark, 0, 0.12, 0.34, 0.32);
      else if (fur.pelt === 'tuxedo') pen.patch(fur.white, [[0, -0.3], [0.07, -0.05], [0.26, 0.1], [0.3, 0.4], [0, 0.5], [-0.3, 0.4], [-0.26, 0.1], [-0.07, -0.05]]);
      else if (fur.pelt === 'tabby' || fur.pelt === 'spots') {
        for (const [dx, down] of [[-0.14, -0.2], [0, -0.16], [0.14, -0.2]]) pen.line(fur.mark, 0.055, [dx * 1.2, -0.42], [dx, down]);
        for (const side of [-1, 1]) for (const dy of [0.02, 0.14]) pen.line(fur.mark, 0.05, [side * 0.56, dy - 0.02], [side * 0.37, dy + 0.02]);
      }
    },
  );
  if (fur.pelt !== 'tuxedo' && fur.pelt !== 'points') for (const side of [-1, 1]) pen.disc(muzzle, side * 0.09, 0.2, 0.125, 0.1);
  const mark = (on: string) => contrastingColor(on, [look.ink, look.pale], 2.2);
  const faceOn = fur.pelt === 'points' ? fur.mark : fur.base;
  for (const side of [-1, 1]) {
    const [ex, ey] = [side * 0.225, 0.015];
    if (mood === 'asleep') pen.line(mark(faceOn), 0.045, [ex - 0.085, ey], [ex, ey + 0.05], [ex + 0.085, ey]);
    else {
      const wide = mood === 'wide' ? 1.14 : 1;
      pen.disc(lerpColor(look.ink, fur.base, 0.12), ex, ey, 0.118 * wide, 0.112 * wide);
      pen.disc(fur.eye, ex, ey, 0.098 * wide, 0.092 * wide);
      pen.disc(look.ink, ex + gaze * 0.035, ey, mood === 'wide' ? 0.066 : 0.03, 0.078 * wide);
      pen.disc(look.pale, ex + 0.03 + gaze * 0.03, ey - 0.035, 0.022);
      if (mood === 'sly') {
        pen.flat(fur.base === fur.eye ? fur.mark : fur.base, (c) => {
          c.arc(ex, ey, 0.124, Math.PI * 0.98, Math.PI * 2.02);
          c.closePath();
        });
        pen.line(mark(fur.base), 0.03, [ex - 0.115, ey], [ex + 0.115, ey]);
      }
    }
  }
  const nose = mark(muzzle);
  pen.patch(contrastRatio(look.blush, muzzle) > 1.35 ? look.blush : nose, [[-0.05, 0.1], [0.05, 0.1], [0, 0.165]]);
  pen.line(nose, 0.028, [-0.09, 0.22], [-0.04, 0.245], [0, 0.19], [0.04, 0.245], [0.09, 0.22]);
  const whisker = lerpColor(look.pale, look.ink, contrastRatio(fur.base, look.pale) < 1.6 ? 0.6 : 0);
  for (const side of [-1, 1]) for (const dy of [0, 0.075]) pen.line(whisker, 0.016, [side * 0.2, 0.19 + dy * 0.7], [side * 0.44, 0.16 + dy], [side * 0.66, 0.15 + dy * 1.9]);
  ctx.restore();
}

/** A leg that ends in a round paw with toes. */
function drawPaw(pen: Pen, fur: Fur, points: readonly Dot[], width: number) {
  const tip = points[points.length - 1];
  const color = fur.pelt === 'points' ? lerpColor(fur.base, fur.mark, 0.5) : fur.base;
  pen.limb(color, width, ...points);
  if (fur.pelt === 'tabby') {
    const [a, b] = [points[points.length - 2], tip];
    for (const t of [0.15, 0.5]) {
      const [cx, cy] = [mix(a[0], b[0], t), mix(a[1], b[1], t)];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [nx, ny] = [(-(b[1] - a[1]) / d) * width * 0.4, ((b[0] - a[0]) / d) * width * 0.4];
      pen.line(fur.mark, width * 0.2, [cx - nx, cy - ny], [cx + nx, cy + ny]);
    }
  }
  const sock = fur.pelt === 'tuxedo' || fur.pelt === 'patches' ? fur.white : fur.pelt === 'points' ? fur.mark : color;
  pen.ball(sock, tip[0], tip[1], width * 0.66, width * 0.58);
  const line = contrastingColor(sock, [pen.ink, fur.white], 2);
  for (const dx of [-0.22, 0.18]) pen.line(line, width * 0.11, [tip[0] + dx * width, tip[1] + width * 0.16], [tip[0] + dx * width, tip[1] + width * 0.42]);
}

function drawTail(pen: Pen, fur: Fur, width: number, ...points: Dot[]) {
  const color = fur.pelt === 'van' || fur.pelt === 'points' ? fur.mark : fur.pelt === 'patches' ? fur.other : fur.base;
  pen.limb(color, width, ...points);
  const n = points.length;
  if (fur.pelt === 'tabby' || fur.pelt === 'spots') {
    for (let i = 0; i < n - 1; i++) {
      for (const t of [0.25, 0.75]) {
        const [a, b] = [points[i], points[i + 1]];
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const [cx, cy] = [mix(a[0], b[0], t), mix(a[1], b[1], t)];
        const [nx, ny] = [(-(b[1] - a[1]) / d) * width * 0.36, ((b[0] - a[0]) / d) * width * 0.36];
        if (d > width * 0.8) pen.line(fur.mark, width * 0.24, [cx - nx, cy - ny], [cx + nx, cy + ny]);
      }
    }
  }
  if (fur.pelt === 'tuxedo') pen.line(fur.white, width * 0.8, points[n - 1], [mix(points[n - 1][0], points[n - 2][0], 0.12), mix(points[n - 1][1], points[n - 2][1], 0.12)]);
}

// ── What a cat does in an open box. Floor at y = 0, box height 1, half width `a`. ──

type Pose = (pen: Pen, look: Look, fur: Fur, a: number, roll: number) => void;

const loafing: Pose = (pen, look, fur, a, roll) => {
  const w = Math.min(a * 0.86, 0.62);
  drawTail(pen, fur, 0.12, [w * 0.7, -0.12], [w * 1.02, -0.1], [w * 0.7, 0.0]);
  pelt(pen, fur, [[-w, -0.04], [-w * 1.02, -0.3], [-w * 0.6, -0.52], [0, -0.56], [w * 0.6, -0.52], [w * 1.02, -0.3], [w, -0.04], [0, 0.02]], [0, -0.28, w, 0.3], true);
  drawHead(pen, look, fur, (roll - 0.5) * 0.2, -0.5, 0.62, (roll - 0.5) * 0.24, roll < 0.4 ? 'asleep' : 'sly', (roll - 0.5) * 2);
  for (const side of [-1, 1]) pen.ball(fur.pelt === 'tuxedo' || fur.pelt === 'patches' ? fur.white : fur.base, side * 0.13, -0.03, 0.1, 0.055);
};

const curledUp: Pose = (pen, look, fur, a) => {
  const w = Math.min(a * 0.9, 0.66);
  pelt(pen, fur, [[-w, -0.24], [-w * 0.7, -0.54], [0, -0.64], [w * 0.7, -0.54], [w, -0.24], [w * 0.6, 0], [-w * 0.6, 0]], [0, -0.32, w, 0.34]);
  drawHead(pen, look, fur, -w * 0.42, -0.24, 0.5, -0.32, 'asleep');
  drawTail(pen, fur, 0.13, [w * 0.86, -0.16], [w * 0.5, -0.03], [0, -0.03], [-w * 0.42, 0.01]);
};

/** Far too big for its box: the fur presses against every side and spills over the edge. */
const squeezed: Pose = (pen, look, fur, a, roll) => {
  pelt(pen, fur, [[-a * 1.03, 0.03], [-a * 1.05, -0.5], [-a * 0.98, -0.97], [0, -1.04], [a * 0.98, -0.97], [a * 1.05, -0.5], [a * 1.03, 0.03], [a * 0.6, 0.14], [0, 0.17], [-a * 0.6, 0.14]], [0, -0.45, a, 0.58], true);
  drawHead(pen, look, fur, (roll - 0.5) * 0.3, -0.56, 0.78, (roll - 0.5) * 0.3, roll < 0.5 ? 'wide' : 'sly', roll < 0.5 ? 0 : 0.8);
  for (const side of [-1, 1]) drawPaw(pen, fur, [[side * a * 0.5, -0.1], [side * a * 0.52, 0.14]], 0.17);
};

/** On its back, head first, looking at the world upside down. */
const upended: Pose = (pen, look, fur, a, roll) => {
  const w = Math.min(a * 0.8, 0.56);
  pelt(pen, fur, [[-w, -0.3], [-w * 0.8, -0.7], [0, -0.86], [w * 0.8, -0.7], [w, -0.3], [w * 0.5, -0.05], [-w * 0.5, -0.05]], [0, -0.45, w, 0.4], true);
  drawTail(pen, fur, 0.11, [w * 0.6, -0.72], [w * 1.05, -0.86], [w * 1.12, -0.6]);
  for (const side of [-1, 1]) {
    drawPaw(pen, fur, [[side * w * 0.5, -0.66], [side * w * 0.72, -0.86], [side * w * 0.6, -0.92]], 0.12);
    drawPaw(pen, fur, [[side * w * 0.8, -0.34], [side * w * 1.05, -0.42], [side * w * 0.86, -0.56]], 0.12);
  }
  drawHead(pen, look, fur, 0, 0.02, 0.62, Math.PI + (roll - 0.5) * 0.3, 'wide');
};

/** The view nobody asked for. */
const backwards: Pose = (pen, _look, fur, a, roll) => {
  const w = Math.min(a * 0.74, 0.5);
  for (const side of [-1, 1]) pen.ball(fur.base, side * 0.14, -0.76, 0.1, 0.16, side * 0.2);
  pelt(pen, fur, [[-w * 0.5, -0.76], [0, -0.82], [w * 0.5, -0.76], [w, -0.34], [w * 0.96, -0.04], [0, 0.02], [-w * 0.96, -0.04], [-w, -0.34]], [0, -0.36, w, 0.44]);
  for (const side of [-1, 1]) pen.ball(fur.pelt === 'tuxedo' ? fur.white : fur.base, side * w * 0.66, -0.03, 0.14, 0.06);
  drawTail(pen, fur, 0.12, [0, -0.12], [w * 0.3, 0.12], [(roll - 0.5) * 0.5, 0.36], [(roll - 0.5) * 0.9, 0.3]);
};

/** Hangs out of the box and swings its paws. */
const draped: Pose = (pen, look, fur, a, roll) => {
  const w = Math.min(a * 0.8, 0.56);
  pelt(pen, fur, [[-w, -0.1], [-w * 0.9, -0.44], [0, -0.56], [w * 0.9, -0.44], [w, -0.1], [0, 0.04]], [0, -0.26, w, 0.3]);
  drawTail(pen, fur, 0.11, [w * 0.7, -0.4], [w * 1, -0.7], [w * 0.7, -0.84]);
  for (const side of [-1, 1]) drawPaw(pen, fur, [[side * 0.26, -0.12], [side * 0.29, 0.1], [side * (0.25 + roll * 0.06), 0.36]], 0.135);
  drawHead(pen, look, fur, 0, -0.16, 0.62, (roll - 0.5) * 0.4, roll < 0.5 ? 'asleep' : 'open', roll - 0.5);
};

const OPEN_POSES: readonly Pose[] = [loafing, squeezed, curledUp, upended, draped, backwards];

// ── Cardboard ───────────────────────────────────────────────────────────────

/** The cut edge of corrugated board: two liners and a wave between them, from (x0, y0) to (x1, y1). */
function cutEdge(pen: Pen, tone: string, x0: number, y0: number, x1: number, y1: number, thick: number) {
  const { ctx, pixel } = pen;
  const long = Math.hypot(x1 - x0, y1 - y0);
  ctx.lineCap = 'butt';
  ctx.strokeStyle = tone;
  ctx.lineWidth = thick;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  if (thick * pixel < 2.4) return;
  const waves = Math.max(3, Math.round(long / (thick * 1.25)));
  const [nx, ny] = [(-(y1 - y0) / long) * thick * 0.3, ((x1 - x0) / long) * thick * 0.3];
  ctx.strokeStyle = lerpColor(tone, pen.ink, 0.55);
  ctx.lineWidth = Math.max(0.7 / pixel, thick * 0.17);
  ctx.beginPath();
  for (let i = 0; i <= waves * 4; i++) {
    const t = i / (waves * 4);
    const s = Math.sin((i / 4) * TAU);
    ctx.lineTo(mix(x0, x1, t) + nx * s, mix(y0, y1, t) + ny * s);
  }
  ctx.stroke();
}

function drawTape(pen: Pen, color: string, x: number, y: number, w: number, h: number) {
  pen.poly(color, [[x, y], [x + w, y], [x + w - 0.012, y + h * 0.25], [x + w + 0.008, y + h * 0.5], [x + w - 0.012, y + h * 0.75], [x + w, y + h], [x, y + h], [x + 0.012, y + h * 0.75], [x - 0.008, y + h * 0.5], [x + 0.012, y + h * 0.25]], 0.004);
}

/** Label with bars, stripes and an address nobody can read */
function drawLabel(pen: Pen, look: Look, color: string, x: number, y: number, size: number, kind: number, rand: Rand) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rand() - 0.5) * 0.24);
  ctx.scale(size, size);
  const own = new Pen(ctx, look.ink, pen.pixel * size, 0.012);
  const dark = lerpColor(look.ink, look.pale, 0.12);
  if (kind < 0.4) {
    own.form(look.pale, (c) => c.roundRect(-0.5, -0.34, 1, 0.68, 0.03));
    own.flat(color, (c) => c.rect(-0.5, -0.34, 1, 0.13));
    let at = -0.42;
    for (let i = 0; i < 11 && at < 0.1; i++) {
      const w = 0.015 + rand() * 0.03;
      own.flat(dark, (c) => c.rect(at, 0.0, w, 0.26));
      at += w + 0.02;
    }
    for (const [ly, long] of [[-0.13, 0.5], [-0.07, 0.36]]) own.line(dark, 0.024, [-0.42, ly], [-0.42 + long, ly]);
    own.disc(color, 0.3, 0.1, 0.12);
  } else if (kind < 0.7) {
    // This way up
    for (const dx of [-0.24, 0.24]) own.flat(dark, (c) => {
      for (const [px, py] of [[0, -0.36], [0.2, -0.1], [0.075, -0.1], [0.075, 0.26], [-0.075, 0.26], [-0.075, -0.1], [-0.2, -0.1]]) c.lineTo(dx + px, py);
    });
    own.flat(dark, (c) => c.rect(-0.46, 0.33, 0.92, 0.06));
  } else {
    // A fish: clearly the most important delivery
    own.ball(color, 0, 0, 0.42, 0.42, 0, 0.012);
    const fish = contrastingColor(color, [look.pale, look.ink], 1.8);
    own.patch(fish, [[-0.3, 0], [-0.12, -0.16], [0.08, -0.08], [0.26, -0.18], [0.22, 0], [0.26, 0.18], [0.08, 0.08], [-0.12, 0.16]]);
    own.disc(color, -0.17, -0.03, 0.03);
  }
  ctx.restore();
}

function drawPrint(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  pen.flat(color, (c) => {
    c.ellipse(0, 0.2, 0.42, 0.34, 0, 0, TAU);
    for (const [px, py] of [[-0.5, -0.18], [-0.18, -0.46], [0.2, -0.46], [0.52, -0.18]]) {
      c.moveTo(px + 0.16, py);
      c.ellipse(px, py, 0.16, 0.21, 0, 0, TAU);
    }
  });
  ctx.restore();
}

type Kind = 'open' | 'low' | 'hole' | 'closed';

interface Box {
  kind: Kind;
  /** Half width, with the height as 1 */
  a: number;
  x: number;
  y: number;
  board: string;
  tape: string;
  tint: string;
  rand: Rand;
  looks: number[];
  fur?: Fur;
  pose: number;
}

// scheme-mode: semantic — board from the warmest colours mixed with the palest, tape, labels and some boxes from the rest, fur from both
export const cardboardBoxCats: PatternGenerator = {
  name: 'cardboard-box-cats',
  displayName: 'Cardboard Box Cats',
  description:
    'A wall of cardboard boxes stacked like bricks, full of cats: loafing, squeezed in, upside down, only ears, only a tail, with paws through holes, tape, labels, wavy edges and scratched corners. Kittens, delivery, moving day.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const cats = getParam(options, paramDefs, 'cats');
    const wear = getParam(options, paramDefs, 'wear');
    // Boxes shrink more slowly than the slider grows, so faces stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.8 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const [firstPelt, peltStep, shiftX, shiftY, firstPose, kindShift] = rolls(place(0), 6);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.34, 0.5, 0.66].map((by) => lerpColor(ink, pale, by)) : strong;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const gold = nearestHue(brights, 40);
    const rust = nearestHue(withoutColor(brights, gold), 14);
    const cool = nearestHue(brights, 220);
    const kraft = lerpColor(lerpColor(gold, rust, 0.36), ink, 0.12);
    const look: Look = { ink, pale, blush: lerpColor(rust, pale, 0.45), eyes: [lerpColor(gold, pale, 0.25), lerpColor(nearestHue(brights, 130), pale, 0.4), lerpColor(cool, pale, 0.5)], brights };
    const boards = [lerpColor(kraft, pale, 0.36), lerpColor(kraft, pale, 0.46), lerpColor(kraft, pale, 0.28), lerpColor(kraft, pale, 0.54)];

    // Sixteen coats, so neighbours rarely match.
    const grey = lerpColor(ink, pale, 0.5);
    const cream = lerpColor(pale, gold, 0.25);
    const ginger = lerpColor(lerpColor(rust, gold, 0.55), pale, 0.12);
    const brown = lerpColor(lerpColor(rust, gold, 0.4), ink, 0.5);
    const black = lerpColor(ink, pale, 0.07);
    const white = lerpColor(pale, cool, 0.04);
    const coats: [Pelt, string, string, string][] = [
      ['tabby', ginger, lerpColor(ginger, ink, 0.36), ginger],
      ['tuxedo', black, black, black],
      ['patches', white, ginger, black],
      ['tabby', grey, lerpColor(grey, ink, 0.55), grey],
      ['points', cream, lerpColor(brown, ink, 0.25), brown],
      ['plain', black, black, black],
      ['spots', lerpColor(gold, pale, 0.35), lerpColor(brown, ink, 0.2), brown],
      ['van', white, ginger, ginger],
      ['patches', white, black, black],
      ['tabby', lerpColor(brown, pale, 0.3), lerpColor(brown, ink, 0.4), brown],
      ['plain', white, white, white],
      ['patches', black, ginger, lerpColor(ginger, brown, 0.6)],
      ['plain', lerpColor(cool, grey, 0.45), grey, grey],
      ['tabby', cream, ginger, ginger],
      ['tuxedo', lerpColor(grey, ink, 0.3), grey, grey],
      ['points', white, lerpColor(cool, ink, 0.45), grey],
    ];

    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const tall = 0.31 * boxSize;
    const cell = 0.84 * boxSize;
    const rows = Math.ceil(halfH / tall) + 2;
    const cols = Math.ceil(halfW / cell) + 2;

    // ── Plan the wall: two boxes per cell, every row moved like bricks
    const boxes: Box[] = [];
    for (let row = -rows; row <= rows; row++) {
      const y = (row + shiftY) * tall;
      if (y < -halfH - tall * 0.6 || y - tall > halfH + tall * 0.1) continue;
      const slide = place(1, row)() * 0.16;
      for (let col = -cols; col <= cols; col++) {
        const from = (col + shiftX + (mod(row, 2) ? 0.25 : 0) + slide) * cell;
        const cut = mix(0.42, 0.58, place(2, col, row)());
        for (const half of [0, 1]) {
          const [x0, x1] = half ? [from + cut * cell, from + cell] : [from, from + cut * cell];
          if (x1 < -halfW - 0.12 || x0 > halfW + 0.12) continue;
          const own = place(3, col, row, half);
          const looks = rolls(own, 10);
          const index = col * 2 + half;
          const order = mod(index + row * 3 + Math.floor(kindShift * 7), 7);
          const home = looks[0] < cats;
          const kind: Kind = home ? (['open', 'low', 'open', 'hole', 'open', 'low', 'open'] as const)[order] : looks[1] < 0.24 ? 'hole' : 'closed';
          const coat = coats[mod(Math.floor(firstPelt * 16) + index * (3 + 2 * Math.floor(peltStep * 4)) + row * 5, coats.length)];
          const tinted = looks[2] < 0.2;
          const board = tinted ? lerpColor(pick(brights, looks[3]), pale, single ? 0.1 : 0.3) : pick(boards, looks[3]);
          boxes.push({
            kind,
            a: ((x1 - x0) / 2 - 0.004) / (tall - 0.008),
            x: (x0 + x1) / 2,
            y: y - 0.004,
            board,
            tape: lerpColor(pick(brights, looks[4]), pale, looks[5] < 0.5 ? 0.45 : 0.1),
            tint: pick(brights, looks[6]),
            rand: own,
            looks,
            fur: home ? { pelt: coat[0], base: coat[1], mark: coat[2], other: coat[3], white, eye: pick(look.eyes, looks[7]), seed: looks[8] } : undefined,
            pose: mod(Math.floor(firstPose * 6) + index + row * 2, OPEN_POSES.length),
          });
        }
      }
    }

    ctx.fillStyle = night ? lerpColor(ink, kraft, 0.1) : lerpColor(ink, kraft, 0.18);
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const size = tall - 0.008;
    const inBox = (box: Box, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(box.x, box.y);
      ctx.scale(size, size);
      draw(new Pen(ctx, ink, size * unit, 0.011));
      ctx.restore();
    };
    const thick = 0.05;
    const lip = (board: string) => lerpColor(board, pale, 0.42);
    const holeOf = ({ a, looks }: Box): Dot => [(looks[9] - 0.5) * a * 0.5, -0.52];

    // ── Boards first: faces, insides, tape and labels
    for (const box of boxes) {
      inBox(box, (pen) => {
        const { a, board, kind, looks, rand: own, tape, tint } = box;
        const marks = rolls(own, 16);
        pen.flat(board, (c) => c.roundRect(-a, -1, 2 * a, 1, 0.015));
        const edge = lerpColor(board, ink, 0.22);
        pen.flat(lerpColor(board, ink, 0.1), (c) => c.rect(-a, -0.09, 2 * a, 0.09));
        pen.flat(lerpColor(board, pale, 0.3), (c) => c.rect(-a, -1, 2 * a, 0.025));
        pen.flat(edge, (c) => c.rect(a - 0.025, -1, 0.025, 1));
        if (kind === 'open') {
          // Looking in: back wall, side walls and floor
          const dark = lerpColor(board, ink, 0.66);
          const [l, t] = [-a + thick, -1 + thick];
          const [bl, bt, bb] = [-a * 0.72, -0.84, -0.17];
          pen.flat(lerpColor(board, ink, 0.55), (c) => c.rect(l, t, 2 * (a - thick), 1 - thick));
          pen.poly(lerpColor(board, ink, 0.76), [[l, t], [-l, t], [-bl, bt], [bl, bt]], 0);
          pen.poly(lerpColor(board, ink, 0.4), [[l, 0], [-l, 0], [-bl, bb], [bl, bb]], 0);
          pen.flat(dark, (c) => c.rect(bl, bt, -2 * bl, bb - bt));
          cutEdge(pen, lip(board), -a, -1 + thick / 2, a, -1 + thick / 2, thick);
          cutEdge(pen, lip(board), -a + thick / 2, -1, -a + thick / 2, 0, thick);
          cutEdge(pen, lip(board), a - thick / 2, -1, a - thick / 2, 0, thick);
          return;
        }
        if (kind === 'low') {
          pen.flat(lerpColor(board, ink, 0.7), (c) => c.rect(-a + thick, -1 + thick, 2 * (a - thick), 1 - thick));
          cutEdge(pen, lip(board), -a, -1 + thick / 2, a, -1 + thick / 2, thick);
          cutEdge(pen, lip(board), -a + thick / 2, -1, -a + thick / 2, 0, thick);
          cutEdge(pen, lip(board), a - thick / 2, -1, a - thick / 2, 0, thick);
          return;
        }
        // The seam of the lid, taped over
        const across = looks[1] < 0.5;
        if (across) {
          pen.line(edge, 0.012, [-a, -0.5], [a, -0.5]);
          for (const side of [-1, 1]) drawTape(pen, tape, side < 0 ? -a : a - 0.24, -0.59, 0.24, 0.18);
          if (kind === 'closed') drawTape(pen, tape, -a, -0.59, 2 * a, 0.18);
        } else if (kind === 'closed') {
          pen.line(edge, 0.012, [0, -1], [0, 0]);
          drawTape(pen, tape, -0.09, -1, 0.18, 0.42);
          drawTape(pen, tape, -0.09, -0.3, 0.18, 0.3);
        }
        const side = marks[0] < 0.5 ? -1 : 1;
        drawLabel(pen, look, tint, side * a * 0.56, marks[1] < 0.5 && across ? -0.79 : -0.24, 0.34, marks[2], own);
      });
    }

    // ── Wear: scratches, dents, prints, torn corners and holes in funny places
    for (const box of boxes) {
      inBox(box, (pen) => {
        const { a, board, kind, rand: own } = box;
        const marks = rolls(own, 20);
        const scar = lerpColor(board, ink, 0.42);
        const raw = lerpColor(board, pale, 0.55);
        const face = kind === 'closed' || kind === 'hole';
        if (face && marks[0] < wear) {
          // Claw marks near a corner: the top layer hangs off in strips
          const [sx, sy] = [(marks[1] < 0.5 ? -1 : 1) * a * 0.72, marks[2] < 0.5 ? -0.9 : -0.44];
          for (let i = 0; i < 5; i++) {
            const dx = (i - 2) * 0.075;
            const end = sy + 0.24 + marks[3 + (i % 4)] * 0.14;
            pen.line(raw, 0.042, [sx + dx + 0.06, sy - 0.03], [sx + dx, sy + 0.1], [sx + dx - 0.04, end]);
            pen.line(scar, 0.016, [sx + dx + 0.078, sy - 0.02], [sx + dx + 0.02, sy + 0.1], [sx + dx - 0.02, end - 0.02]);
          }
        }
        if (marks[13] < wear * 0.55) {
          // Rubbed raw along the bottom, down to the wave inside
          const [mx, long] = [a * mix(-0.6, 0.6, marks[14]), mix(0.16, 0.3, marks[15])];
          pen.poly(lip(board), [[mx - long, 0], [mx - long * 0.8, -0.09], [mx - long * 0.3, -0.07], [mx, -0.13], [mx + long * 0.5, -0.08], [mx + long, 0]], 0.006);
          for (let i = 0; i < 6; i++) pen.line(scar, 0.013, [mx + (i - 2.5) * long * 0.26, -0.012], [mx + (i - 2.5) * long * 0.26, -0.055]);
        }
        if (kind === 'closed' && marks[16] < wear * 0.5) {
          // A hole in a funny place
          const [mx, my] = [a * mix(-0.7, 0.7, marks[17]), mix(-0.32, -0.12, marks[18])];
          const torn = Array.from({ length: 11 }, (_, i): Dot => {
            const r = 0.1 * (1 + 0.24 * Math.sin(i * 2.6 + marks[17] * 20));
            return [mx + Math.cos((i / 11) * TAU) * r, my + Math.sin((i / 11) * TAU) * r];
          });
          pen.blob(raw, torn.map(([px, py]) => [mx + (px - mx) * 1.3, my + (py - my) * 1.3]), 0.004);
          pen.patch(lerpColor(ink, board, 0.1), torn);
          if (marks[19] < 0.6) {
            pen.disc(look.eyes[1], mx, my, 0.045);
            pen.disc(ink, mx, my, 0.014, 0.038);
          }
        }
        if (face && marks[7] < wear * 0.8) {
          for (let i = 0; i < 3; i++) drawPrint(pen, lerpColor(board, ink, 0.34), a * mix(-0.5, 0.3, marks[8]) + i * 0.2, -0.16 - i * 0.13 - (i % 2) * 0.07, 0.075, 0.9);
        }
        if (marks[9] < wear * 0.75) {
          // A bitten corner shows the raw board
          const cx = marks[10] < 0.5 ? -a : a;
          const s = Math.sign(cx);
          pen.poly(lerpColor(ink, board, 0.2), [[cx, -1], [cx - s * 0.28, -1], [cx - s * 0.21, -0.93], [cx - s * 0.17, -0.9], [cx - s * 0.08, -0.86], [cx - s * 0.07, -0.78], [cx, -0.74]], 0);
          pen.line(raw, 0.026, [cx - s * 0.28, -0.995], [cx - s * 0.2, -0.92], [cx - s * 0.08, -0.86], [cx - s * 0.06, -0.78], [cx, -0.735]);
        }
        if (face && marks[11] < wear * 0.6) {
          const [dx, dy] = [a * mix(-0.5, 0.5, marks[12]), -0.12];
          pen.line(lerpColor(board, ink, 0.28), 0.014, [dx - 0.14, dy + 0.03], [dx, dy - 0.02], [dx + 0.12, dy + 0.04]);
          pen.line(raw, 0.012, [dx - 0.13, dy + 0.045], [dx, dy - 0.004], [dx + 0.11, dy + 0.055]);
        }
      });
    }

    // ── Flaps lie over the boxes next to them, cats over the flaps
    for (const box of boxes.filter(({ kind }) => kind === 'open')) {
      inBox(box, (pen) => {
        const { a, board, rand: own } = box;
        const [swing, second, tone] = rolls(own, 3);
        const flap = lerpColor(board, pale, 0.12);
        const hang = mix(0.2, 0.34, swing);
        pen.poly(lerpColor(board, ink, 0.05), [[-a + 0.02, -0.01], [a - 0.02, -0.01], [a + 0.03, hang], [-a - 0.03, hang]], 0.01);
        cutEdge(pen, lip(board), -a - 0.03, hang - 0.02, a + 0.03, hang - 0.02, 0.04);
        if (tone < wear) drawPrint(pen, lerpColor(board, ink, 0.32), a * mix(-0.6, 0.6, second), hang * 0.5, 0.08, second * 2 - 1);
        if (second < 0.55) {
          const s = tone < 0.5 ? -1 : 1;
          const out = mix(0.14, 0.24, swing);
          pen.poly(flap, [[s * a, -0.98], [s * (a + out), -0.9], [s * (a + out), -0.12], [s * a, -0.03]], 0.01);
          cutEdge(pen, lip(board), s * (a + out - 0.018), -0.9, s * (a + out - 0.018), -0.12, 0.036);
        }
      });
    }
    for (const box of boxes) {
      inBox(box, (pen) => {
        const { a, board, kind, looks, rand: own, fur } = box;
        const [swing, second, tone] = rolls(own, 3);
        if (kind === 'low') {
          const wall = -0.5;
          const front = () => {
            pen.form(board, (c) => c.rect(-a, wall, 2 * a, -wall), 0.008);
            cutEdge(pen, lip(board), -a, wall + 0.022, a, wall + 0.022, 0.044);
            drawLabel(pen, look, box.tint, (tone < 0.5 ? -1 : 1) * a * 0.45, -0.21, 0.32, second, own);
            if (swing < wear) for (let i = 0; i < 4; i++) pen.line(lerpColor(board, ink, 0.4), 0.014, [(tone < 0.5 ? 1 : -1) * a * 0.5 + i * 0.06, -0.4], [(tone < 0.5 ? 1 : -1) * a * 0.5 + i * 0.06 - 0.03, -0.24 + second * 0.06]);
          };
          if (!fur) front();
          else {
            const at = (looks[9] - 0.5) * a * 0.7;
            clipped(ctx, () => ctx.rect(-a + thick, -1.3, 2 * (a - thick), 1.3), () => {
              if (looks[1] < 0.3) {
                // Only the ears
                drawHead(pen, look, fur, at, -0.24, 0.72, 0, 'open');
              } else if (looks[1] < 0.55) {
                // Only the tail
                drawTail(pen, fur, 0.15, [at, -0.3], [at + 0.05, -0.62], [at - 0.12, -0.84], [at - 0.3, -0.78]);
              } else drawHead(pen, look, fur, at, -0.62, 0.68, (looks[9] - 0.5) * 0.3, looks[1] < 0.8 ? 'open' : 'sly', (looks[8] - 0.5) * 2);
            });
            front();
            if (looks[1] < 0.3 || looks[1] >= 0.55) for (const side of [-1, 1]) pen.ball(fur.pelt === 'tuxedo' || fur.pelt === 'patches' ? white : fur.pelt === 'points' ? fur.mark : fur.base, at + side * 0.3, wall + 0.01, 0.095, 0.075);
          }
        }
        if (kind === 'open' && fur) {
          // Fur stays inside the box at the top and the sides, and may hang out at the front.
          const pose = OPEN_POSES[box.pose];
          const free = pose === squeezed;
          clipped(ctx, () => ctx.rect(free ? -a - 0.1 : -a + thick, free ? -1.05 : -1 + thick, 2 * (free ? a + 0.1 : a - thick), 1.6), () => pose(pen, look, fur, a - thick, looks[9]));
        }
        if (kind === 'hole') {
          const [hx, hy] = holeOf(box);
          const r = 0.31;
          const watched = looks[8] < 0.75;
          const deep = lerpColor(ink, board, 0.08);
          pen.flat(lerpColor(board, pale, 0.5), (c) => c.ellipse(hx, hy + 0.012, r + 0.03, r + 0.03, 0, 0, TAU));
          pen.disc(deep, hx, hy, r);
          if (!fur) {
            // Nobody home, or is there?
            if (watched) for (const side of [-1, 1]) {
              pen.disc(look.eyes[0], hx + side * 0.1, hy, 0.055, 0.062);
              pen.disc(ink, hx + side * 0.1, hy, 0.018, 0.05);
            }
          } else if (looks[1] < 0.36) {
            // Eyes in the dark and one quick paw
            for (const side of [-1, 1]) {
              pen.disc(fur.eye, hx + side * 0.11, hy - 0.08, 0.068, 0.074);
              pen.disc(ink, hx + side * 0.11, hy - 0.08, 0.022, 0.06);
            }
            drawPaw(pen, fur, [[hx + 0.02, hy + 0.16], [hx + 0.14, hy + 0.34], [hx + 0.1, hy + 0.56]], 0.15);
          } else if (looks[1] < 0.6) {
            // The tail end of a cat that walked on
            clipped(ctx, () => ctx.ellipse(hx, hy, r, r, 0, 0, TAU), () => pelt(pen, fur, [[hx - 0.24, hy + 0.3], [hx - 0.22, hy - 0.08], [hx, hy - 0.2], [hx + 0.22, hy - 0.08], [hx + 0.24, hy + 0.3]], [hx, hy + 0.05, 0.24, 0.26]));
            drawTail(pen, fur, 0.12, [hx, hy - 0.02], [hx + 0.16, hy + 0.26], [hx + 0.06, hy + 0.5], [hx - 0.12, hy + 0.5]);
          } else {
            // Head and paws pushed through
            for (const side of [-1, 1]) drawPaw(pen, fur, [[hx + side * 0.14, hy + 0.14], [hx + side * 0.18, hy + 0.34]], 0.14);
            drawHead(pen, look, fur, hx, hy - 0.01, 0.62, (looks[8] - 0.5) * 0.4, 'open', (looks[8] - 0.5) * 2);
          }
        }
      });
    }
    ctx.restore();
  },
};
