import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'maskSize', label: 'Mask Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'feathers', label: 'Feathers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'ornament', label: 'Ornament (plain to rich)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = () => void;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function clipped(ctx: Ctx, outline: Trace, draw: Trace) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

/** Filled shape with a gap line around it, so neighbours of one colour stay apart. */
function cut(ctx: Ctx, color: string, gap: string, draw: Trace, width = 0.045) {
  stroke(ctx, gap, width, draw);
  paint(ctx, color, draw);
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

/** [x, y], or [x, y, 1] for a sharp corner. */
type Knot = readonly [number, number, 1?];

/** Closed curve through the knots. Curves break at corners. */
function spline(ctx: Ctx, knots: readonly Knot[]) {
  const count = knots.length;
  ctx.moveTo(knots[0][0], knots[0][1]);
  for (let i = 0; i < count; i++) {
    const [a, b] = [knots[i], knots[(i + 1) % count]];
    const [before, after] = [knots[(i - 1 + count) % count], knots[(i + 2) % count]];
    const [ax, ay] = a[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(b[0] - before[0]) / 6, (b[1] - before[1]) / 6];
    const [bx, by] = b[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(after[0] - a[0]) / 6, (after[1] - a[1]) / 6];
    ctx.bezierCurveTo(a[0] + ax, a[1] + ay, b[0] - bx, b[1] - by, b[0], b[1]);
  }
  ctx.closePath();
}
type Knots = readonly Knot[];

/** Close a right half, given from the top centre to the bottom centre, with its mirror image. */
const mirrored = (right: Knots): Knots => [
  ...right,
  ...right
    .slice(right[right.length - 1][0] === 0 ? 0 : undefined)
    .filter(([x]) => x !== 0)
    .reverse()
    .map(([x, y, sharp]): Knot => (sharp ? [-x, y, 1] : [-x, y])),
];
const flip = (knots: Knots): Knots => knots.map(([x, y, sharp]): Knot => (sharp ? [-x, y, 1] : [-x, y])).reverse();

/** Evenly spread points on a closed curve, for beads and lace. */
function along(knots: Knots, spacing: number): [number, number][] {
  const count = knots.length;
  const dense: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((d) => knots[(i + d + count) % count]);
    const [m1, m2] = [p1[2] ? [p2[0] - p1[0], p2[1] - p1[1]] : [(p2[0] - p0[0]) / 2, (p2[1] - p0[1]) / 2], p2[2] ? [p2[0] - p1[0], p2[1] - p1[1]] : [(p3[0] - p1[0]) / 2, (p3[1] - p1[1]) / 2]];
    for (let s = 0; s < 14; s++) {
      const t = s / 14;
      const [a, b, c, d] = [2 * t ** 3 - 3 * t * t + 1, t ** 3 - 2 * t * t + t, -2 * t ** 3 + 3 * t * t, t ** 3 - t * t];
      dense.push([a * p1[0] + b * m1[0] + c * p2[0] + d * m2[0], a * p1[1] + b * m1[1] + c * p2[1] + d * m2[1]]);
    }
  }
  const total = dense.reduce((sum, [x, y], i) => sum + Math.hypot(x - dense[(i + 1) % dense.length][0], y - dense[(i + 1) % dense.length][1]), 0);
  const step = total / Math.max(3, Math.round(total / spacing));
  const result: [number, number][] = [];
  let next = 0;
  let walked = 0;
  for (let i = 0; i < dense.length; i++) {
    const [a, b] = [dense[i], dense[(i + 1) % dense.length]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next < walked + length && next < total - step * 0.5) {
      const t = (next - walked) / length;
      result.push([mix(a[0], b[0], t), mix(a[1], b[1], t)]);
      next += step;
    }
    walked += length;
  }
  return result;
}

/** Paints of one mask. `px` is the number of pixels in one length unit. */
interface Look {
  ctx: Ctx;
  px: number;
  gap: string;
  ink: string;
  pale: string;
  left: Tone;
  right: Tone;
  trim: Tone;
  accent: Tone;
  plume: Tone;
  plume2: Tone;
  feathers: number;
  ornament: number;
  print: number;
  random: Rand;
}

// ── Feathers, gems and ribbons ──────────────────────────────────────────────

/** Feather with its quill at (0, 0), pointing up. Soft barbs make the edge. */
function drawFeather(look: Look, length: number, wide: number, curl: number, tone: Tone, eye?: Tone) {
  const { ctx, px, gap } = look;
  const tipX = curl * length;
  const tipY = -length * (1 - 0.2 * Math.abs(curl));
  const at = (t: number): [number, number] => {
    const u = 1 - t;
    return [2 * u * t * -0.05 * tipX + t * t * tipX, 2 * u * t * -0.62 * length + t * t * tipY];
  };
  const steps = 13;
  const soft: [number, number][] = [];
  for (const side of [1, -1]) {
    for (let k = 0; k <= steps; k++) {
      const t = 0.1 + 0.9 * (side === 1 ? k / steps : 1 - k / steps);
      const [x, y] = at(t);
      const [ax, ay] = at(Math.max(0, t - 0.04));
      const [bx, by] = at(Math.min(1, t + 0.04));
      const long = Math.hypot(bx - ax, by - ay) || 1;
      const w = wide * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.86)) ** 0.6 * (k % 2 ? 1.08 : 0.9) * (t > 0.99 ? 0.3 : 1);
      soft.push([x - ((by - ay) / long) * side * -w, y + ((bx - ax) / long) * side * -w]);
    }
  }
  const outline = () => {
    ctx.moveTo(0, 0);
    for (let i = 0; i < soft.length; i++) {
      const [x, y] = soft[i];
      const [nx, ny] = soft[Math.min(soft.length - 1, i + 1)];
      ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    }
    ctx.closePath();
  };
  cut(ctx, tone.mid, gap, outline, 0.03);
  if (px * length > 26) {
    const barbs = Math.min(22, Math.max(7, Math.round((px * length) / 6)));
    for (const [side, color] of [[1, tone.light], [-1, tone.deep]] as const) {
      stroke(ctx, color, Math.max(0.011, 0.7 / px), () => {
        for (let i = 1; i < barbs; i++) {
          const t = 0.12 + (i / barbs) * 0.8;
          const [x, y] = at(t);
          const [bx, by] = at(Math.min(1, t + 0.1));
          const [dx, dy] = [bx - x, by - y];
          const long = Math.hypot(dx, dy) || 1;
          const w = wide * 0.86 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.86)) ** 0.6;
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(
            x + (dx / long) * w * 0.3 + (dy / long) * side * -w * 0.6,
            y + (dy / long) * w * 0.3 - (dx / long) * side * -w * 0.6,
            x + (dx / long) * w * 0.95 + (dy / long) * side * -w * 0.92,
            y + (dy / long) * w * 0.95 - (dx / long) * side * -w * 0.92,
          );
        }
      });
    }
  }
  if (eye) {
    const [x, y] = at(0.8);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(curl * 1.5);
    paint(ctx, eye.light, () => ctx.ellipse(0, 0, wide * 0.66, wide * 0.86, 0, 0, TAU));
    paint(ctx, eye.mid, () => ctx.ellipse(0, wide * 0.06, wide * 0.46, wide * 0.6, 0, 0, TAU));
    paint(ctx, tone.deep, () => ctx.ellipse(0, wide * 0.16, wide * 0.25, wide * 0.32, 0, 0, TAU));
    ctx.restore();
  }
  stroke(ctx, tone.light, Math.max(0.016, 0.8 / px), () => {
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(-0.05 * tipX, -0.62 * length, ...at(0.94));
  });
}

/** Symmetrical fan of feathers around (x, y), outermost first. */
function drawFan(look: Look, x: number, y: number, length: number, spread: number) {
  const { ctx, feathers, plume, plume2, accent } = look;
  const pairs = 1 + Math.round(feathers * 3);
  const reach = length * (0.7 + 0.4 * feathers);
  for (const [layer, size, tone, eye] of [[0, 1, plume, accent], [1, 0.66, plume2, undefined]] as const) {
    const count = Math.max(1, pairs - layer);
    for (let i = count; i >= 0; i--) {
      for (const side of i === 0 ? [0] : [-1, 1]) {
        const turn = (i / Math.max(1, count)) * spread * (layer ? 0.86 : 1);
        ctx.save();
        ctx.translate(x + side * 0.03 * i, y);
        ctx.rotate(side * turn);
        drawFeather(look, reach * size * (1 - 0.12 * (i / count)), 0.15 * (layer ? 0.85 : 1), side * 0.24, tone, eye);
        ctx.restore();
      }
    }
  }
}

function drawGem(look: Look, x: number, y: number, r: number, tone: Tone, shape: 'oval' | 'drop' | 'lozenge' = 'oval') {
  const { ctx, trim, px } = look;
  const outline = (s: number): Knots =>
    shape === 'lozenge'
      ? [[x, y - r * 1.4 * s, 1], [x + r * s, y, 1], [x, y + r * 1.4 * s, 1], [x - r * s, y, 1]]
      : shape === 'drop'
        ? [[x, y - r * 1.7 * s, 1], [x + r * 0.8 * s, y + r * 0.1 * s], [x + r * 0.55 * s, y + r * 0.85 * s], [x, y + r * 1.1 * s], [x - r * 0.55 * s, y + r * 0.85 * s], [x - r * 0.8 * s, y + r * 0.1 * s]]
        : [[x, y - r * 1.2 * s], [x + r * s, y], [x, y + r * 1.2 * s], [x - r * s, y]];
  paint(ctx, trim.mid, () => spline(ctx, outline(1.42)));
  paint(ctx, tone.mid, () => spline(ctx, outline(1)));
  if (px * r < 3) return;
  clipped(ctx, () => spline(ctx, outline(1)), () => {
    paint(ctx, tone.deep, () => {
      ctx.moveTo(x, y);
      ctx.lineTo(x + r * 2, y - r * 0.4);
      ctx.lineTo(x + r, y + r * 2);
      ctx.lineTo(x - r * 0.4, y + r * 2);
    });
    paint(ctx, tone.light, () => {
      ctx.moveTo(x, y);
      ctx.lineTo(x - r * 2, y - r * 0.3);
      ctx.lineTo(x - r, y - r * 2);
      ctx.lineTo(x + r * 0.2, y - r * 2);
    });
  });
}

/** Ribbon that turns over as it falls, from (x, y) to one side. */
function drawRibbon(look: Look, x: number, y: number, side: number, long: number, tone: Tone) {
  const { ctx, gap } = look;
  const count = 3;
  const turn = (i: number) => ({ x: x + side * (i * 0.07 + (i % 2) * 0.16), y: y + (i * long) / count });
  const trace = (i: number, w: number) => () => {
    const [a, b] = [turn(i), turn(i + 1)];
    const middle = (a.y + b.y) / 2;
    ctx.moveTo(a.x - w / 2, a.y);
    ctx.bezierCurveTo(a.x - w * 0.6, middle, b.x - w * 0.6, middle, b.x - w / 2, b.y);
    if (i === count - 1) {
      ctx.lineTo(b.x - w * 0.45, b.y + 0.14);
      ctx.lineTo(b.x + side * 0.02, b.y + 0.04);
      ctx.lineTo(b.x + w * 0.6, b.y + 0.12);
    }
    ctx.lineTo(b.x + w / 2, b.y);
    ctx.bezierCurveTo(b.x + w * 0.6, middle, a.x + w * 0.6, middle, a.x + w / 2, a.y);
    ctx.closePath();
  };
  for (const i of [1, 0, 2]) cut(ctx, i === 1 ? tone.deep : tone.mid, gap, trace(i, 0.15), 0.035);
}

// ── Shapes ──────────────────────────────────────────────────────────────────

const HALF = mirrored([[0, -0.3], [0.2, -0.4], [0.55, -0.46], [0.98, -0.66, 1], [0.94, -0.24], [0.76, 0.12], [0.5, 0.27], [0.3, 0.2], [0.17, 0.12], [0.11, 0.28], [0, 0.33]]);
const WINGS = mirrored([[0, -0.2, 1], [0.24, -0.5], [0.62, -0.78], [0.98, -0.7], [0.96, -0.32], [0.76, -0.1, 1], [0.84, 0.16], [0.6, 0.42], [0.32, 0.3], [0.15, 0.1], [0.08, 0.22], [0, 0.26]]);
const CAT = mirrored([[0, -0.36], [0.24, -0.4], [0.4, -0.52, 1], [0.74, -0.98, 1], [0.8, -0.4], [0.8, -0.02], [0.62, 0.26], [0.34, 0.26], [0.2, 0.2], [0.13, 0.34], [0, 0.36]]);
const FACE = mirrored([[0, -0.94], [0.42, -0.84], [0.64, -0.5], [0.66, -0.08], [0.55, 0.36], [0.32, 0.76], [0, 0.93]]);
const BEAKED = mirrored([[0, -0.66], [0.42, -0.58], [0.64, -0.3], [0.6, 0.02], [0.4, 0.2], [0.25, 0.42], [0.16, 0.86], [0, 1.3, 1]]);
const JAW = mirrored([[0, -0.62], [0.42, -0.56], [0.55, -0.24], [0.5, 0.06], [0.44, 0.26, 1], [0.66, 0.74, 1], [0.32, 0.62], [0, 0.72, 1]]);
const ROUND = mirrored([[0, -0.6], [0.42, -0.44], [0.6, 0], [0.42, 0.44], [0, 0.62]]);

const EYE: Knots = [[0.15, 0.02, 1], [0.27, -0.12], [0.45, -0.17], [0.6, -0.14, 1], [0.5, 0.0], [0.32, 0.06]];
const eyeAt = (dx: number, dy: number, scale = 1, lift = 1): Knots =>
  EYE.map(([x, y, sharp]): Knot => {
    const [nx, ny] = [(x - 0.37) * scale + 0.37 + dx, y * scale * lift + dy];
    return sharp ? [nx, ny, 1] : [nx, ny];
  });
const roundEye = (x: number, y: number, r: number): Knots =>
  Array.from({ length: 8 }, (_, i): Knot => [x + Math.cos((i / 8) * TAU) * r, y + Math.sin((i / 8) * TAU) * r]);

interface Mask {
  body: Knots;
  eye: Knots;
  /** Half height above and below the middle, to centre and scale the mask in its circle. */
  top: number;
  low: number;
  wide: number;
  behind?: (look: Look) => void;
  detail: (look: Look) => void;
  over?: (look: Look) => void;
}

function drawScrolls(look: Look, scale: number, x: number, y: number) {
  const { ctx, trim, ornament, px } = look;
  if (px * scale < 26) return;
  const width = Math.max(0.026 * scale, 1 / px);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * x, y);
    ctx.scale(side * scale, scale);
    stroke(ctx, trim.mid, width / scale, () => {
      ctx.moveTo(-0.12, 0.06);
      ctx.bezierCurveTo(0.02, -0.12, 0.26, -0.14, 0.3, 0.0);
      ctx.bezierCurveTo(0.32, 0.12, 0.15, 0.12, 0.17, 0.02);
      if (ornament > 0.45) {
        ctx.moveTo(-0.04, -0.02);
        ctx.bezierCurveTo(-0.04, -0.18, 0.12, -0.24, 0.16, -0.17);
        ctx.bezierCurveTo(0.19, -0.1, 0.09, -0.08, 0.08, -0.14);
      }
    });
    if (ornament > 0.45) for (const [dx, dy] of [[0.38, -0.04], [0.42, 0.05], [0.24, -0.2]]) disc(ctx, trim.mid, dx, dy, 0.026);
    ctx.restore();
  }
}

/** Paint for one half of a mask: diamonds, dots, rays or plain. */
function drawPrint(look: Look, side: number, body: Tone, other: Tone) {
  const { ctx, print, px, ornament } = look;
  if (px < 22 || ornament < 0.35) return;
  const kind = Math.floor(print * 4);
  ctx.save();
  ctx.beginPath();
  ctx.rect(side < 0 ? -2 : 0, -2, 2, 4);
  ctx.clip();
  if (kind === 0) {
    paint(ctx, other.mid, () => {
      for (let row = -8; row <= 8; row++) {
        for (let i = 0; i < 9; i++) {
          if ((row + i) % 2) continue;
          const [x, y] = [side * i * 0.125, row * 0.17];
          ctx.moveTo(x, y - 0.17);
          ctx.lineTo(x + 0.125, y);
          ctx.lineTo(x, y + 0.17);
          ctx.lineTo(x - 0.125, y);
          ctx.closePath();
        }
      }
    });
  } else if (kind === 1) {
    paint(ctx, body.light, () => {
      for (let row = -9; row <= 9; row++) {
        for (let i = 0; i < 9; i++) {
          const [x, y] = [side * (i + (Math.abs(row) % 2) * 0.5) * 0.14, row * 0.12];
          ctx.moveTo(x + 0.026, y);
          ctx.arc(x, y, 0.026, 0, TAU);
        }
      }
    });
  } else if (kind === 2) {
    paint(ctx, body.light, () => {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * 2, Math.sin(a) * 2);
        ctx.lineTo(Math.cos(a + 0.2) * 2, Math.sin(a + 0.2) * 2);
        ctx.closePath();
      }
    });
  }
  ctx.restore();
}

function drawLips(look: Look, y: number, scale: number, tone: Tone) {
  const { ctx } = look;
  ctx.save();
  ctx.translate(0, y);
  ctx.scale(scale, scale);
  paint(ctx, tone.mid, () => spline(ctx, [[-0.2, 0, 1], [-0.08, -0.085], [0, -0.05, 1], [0.08, -0.085], [0.2, 0, 1], [0.09, 0.1], [0, 0.12], [-0.09, 0.1]]));
  stroke(ctx, tone.deep, 0.024, () => {
    ctx.moveTo(-0.17, 0.004);
    ctx.quadraticCurveTo(-0.06, 0.03, 0, 0.01);
    ctx.quadraticCurveTo(0.06, 0.03, 0.17, 0.004);
  });
  ctx.restore();
}

/** Bridge and tip of the nose, one side in shade. */
function drawNose(look: Look, top: number, tip: number, wide: number) {
  const { ctx, right, left, px } = look;
  if (px < 24) return;
  ctx.globalAlpha = 0.5;
  paint(ctx, right.deep, () => {
    ctx.moveTo(0.02, top);
    ctx.quadraticCurveTo(0.05, mix(top, tip, 0.6), wide, tip - 0.02);
    ctx.quadraticCurveTo(wide * 0.8, tip + 0.05, 0, tip + 0.03);
    ctx.quadraticCurveTo(0.03, mix(top, tip, 0.6), 0.02, top);
  });
  ctx.globalAlpha = 1;
  stroke(ctx, left.light, 0.026, () => {
    ctx.moveTo(-0.03, top + 0.04);
    ctx.quadraticCurveTo(-0.045, mix(top, tip, 0.6), -0.03, tip - 0.06);
  });
}

function drawBell(look: Look, x: number, y: number) {
  const { ctx, trim, gap } = look;
  cut(ctx, trim.mid, gap, () => ctx.arc(x, y, 0.085, 0, TAU), 0.03);
  stroke(ctx, trim.deep, 0.02, () => {
    ctx.moveTo(x - 0.075, y + 0.01);
    ctx.lineTo(x + 0.075, y + 0.01);
    ctx.moveTo(x, y + 0.03);
    ctx.lineTo(x, y + 0.075);
  });
  disc(ctx, trim.light, x - 0.03, y - 0.035, 0.02);
}

const foreheadGem = (look: Look, y: number, r: number) => {
  drawGem(look, 0, y, r, look.accent, look.print < 0.5 ? 'oval' : 'lozenge');
  if (look.ornament > 0.5) for (const side of [-1, 1]) disc(look.ctx, look.trim.light, side * r * 2, y + 0.01, r * 0.3);
};

const ruff = (look: Look, y: number, r: number) => {
  const { ctx, gap, trim } = look;
  const tone = look.plume2;
  const count = 13;
  for (const [layer, size] of [[0, 1], [1, 0.8]]) {
    for (let i = 0; i <= count; i++) {
      const a = Math.PI * mix(-0.06, 1.06, i / count);
      const [x, py] = [Math.cos(a) * r * size, y + Math.sin(a) * r * size * 0.72];
      cut(ctx, layer ? (i % 2 ? tone.light : tone.mid) : i % 2 ? tone.mid : tone.deep, gap, () => ctx.ellipse(x * 0.8, mix(y, py, 0.8), 0.115, 0.27 * size, a - Math.PI / 2, 0, TAU), 0.024);
    }
    if (layer) paint(ctx, trim.deep, () => ctx.ellipse(0, y, r * 0.5, r * 0.32, 0, 0, TAU));
  }
};

const halfDetail = (y: number) => (look: Look) => {
  drawScrolls(look, 0.9, 0.62, y - 0.02);
  drawNose(look, -0.12, 0.24, 0.09);
};

const MASKS: Record<string, Mask> = {
  half: {
    body: HALF, eye: eyeAt(0.02, -0.08), top: 1.5, low: 0.4, wide: 1,
    behind: (look) => drawFan(look, 0, -0.26, 1.24, 1.05),
    detail: halfDetail(-0.32),
    over: (look) => foreheadGem(look, -0.27, 0.085),
  },
  wings: {
    body: WINGS, eye: eyeAt(-0.02, -0.1, 0.92), top: 1.32, low: 0.45, wide: 1,
    behind: (look) => {
      drawFan(look, 0, -0.18, 1.08, 0.56);
      stroke(look.ctx, look.trim.mid, 0.024, () => {
        for (const side of [-1, 1]) {
          look.ctx.moveTo(0, -0.2);
          look.ctx.bezierCurveTo(side * 0.1, -0.7, side * 0.2, -0.95, side * 0.4, -0.94);
        }
      });
    },
    detail: (look) => {
      const { ctx, trim, accent } = look;
      for (const side of [-1, 1]) {
        paint(ctx, accent.mid, () => spline(ctx, [[side * 0.6, -0.42], [side * 0.8, -0.66], [side * 0.94, -0.56], [side * 0.8, -0.36]]));
        paint(ctx, accent.light, () => ctx.ellipse(side * 0.56, 0.24, 0.12, 0.075, side * -0.4, 0, TAU));
        disc(ctx, trim.mid, side * 0.84, -0.52, 0.045);
      }
      drawNose(look, -0.08, 0.17, 0.07);
    },
    over: (look) => foreheadGem(look, -0.2, 0.07),
  },
  cat: {
    body: CAT, eye: eyeAt(0.02, -0.06, 0.95, 1.35), top: 1.0, low: 0.46, wide: 0.95,
    detail: (look) => {
      const { ctx, accent, ink, trim, left } = look;
      for (const side of [-1, 1]) {
        paint(ctx, accent.mid, () => spline(ctx, [[side * 0.48, -0.5, 1], [side * 0.68, -0.8, 1], [side * 0.71, -0.42, 1]]));
      }
      drawScrolls(look, 0.7, 0.14, -0.26);
      drawNose(look, -0.1, 0.2, 0.09);
      paint(ctx, contrastingColor(left.mid, [ink, trim.deep], 1.6), () => spline(ctx, [[-0.1, 0.2, 1], [0.1, 0.2, 1], [0, 0.31]]));
    },
    over: (look) => {
      const { ctx, trim } = look;
      stroke(ctx, trim.mid, 0.02, () => {
        for (const side of [-1, 1]) {
          for (const [y, end] of [[0.12, 0.0], [0.18, 0.16], [0.24, 0.32]]) {
            ctx.moveTo(side * 0.42, y);
            ctx.quadraticCurveTo(side * 0.8, y - 0.04, side * 1.08, end);
          }
        }
      });
      foreheadGem(look, -0.24, 0.065);
    },
  },
  face: {
    body: FACE, eye: eyeAt(-0.05, -0.12, 0.8), top: 1.85, low: 1.2, wide: 1,
    behind: (look) => {
      ruff(look, 0.72, 0.82);
      drawFan(look, 0, -0.68, 1.2, 1.3);
    },
    detail: (look) => {
      const { ctx, accent, trim, ornament } = look;
      drawScrolls(look, 1, 0.3, -0.44);
      drawNose(look, -0.12, 0.3, 0.11);
      drawLips(look, 0.52, 1, accent);
      for (const side of [-1, 1]) {
        paint(ctx, side < 0 ? look.right.mid : look.left.mid, () => spline(ctx, [[side * 0.33, 0.04, 1], [side * 0.42, 0.24, 1], [side * 0.33, 0.46, 1], [side * 0.24, 0.24, 1]]));
        if (ornament > 0.45) for (const y of [0.56, 0.64]) disc(ctx, trim.mid, side * (0.35 - (y - 0.56) * 0.6), y, 0.022);
      }
    },
    over: (look) => {
      const { ctx, trim, accent, ornament } = look;
      // Tiara
      cut(ctx, trim.mid, look.gap, () => spline(ctx, [[-0.62, -0.62, 1], [-0.4, -0.94], [-0.2, -0.9, 1], [0, -1.14, 1], [0.2, -0.9, 1], [0.4, -0.94], [0.62, -0.62, 1], [0.3, -0.72], [0, -0.75], [-0.3, -0.72]]), 0.03);
      drawGem(look, 0, -0.91, 0.075, accent, 'drop');
      if (ornament > 0.35) for (const x of [-0.36, 0.36]) drawGem(look, x, -0.8, 0.045, look.left);
    },
  },
  beak: {
    body: BEAKED, eye: roundEye(0.32, -0.16, 0.135), top: 1.35, low: 1.34, wide: 0.95,
    behind: (look) => drawFan(look, 0, -0.44, 0.95, 1.15),
    detail: (look) => {
      const { ctx, trim, accent, px, ornament } = look;
      const beak = mirrored([[0, -0.3], [0.13, -0.05], [0.25, 0.2], [0.26, 0.42], [0.18, 0.9], [0, 1.34, 1]]);
      paint(ctx, accent.deep, () => spline(ctx, beak));
      clipped(ctx, () => spline(ctx, beak), () => {
        paint(ctx, accent.mid, () => ctx.rect(-1, -1, 1, 3));
        stroke(ctx, accent.light, 0.036, () => {
          ctx.moveTo(-0.02, -0.18);
          ctx.quadraticCurveTo(-0.045, 0.5, -0.01, 1.1);
        });
        if (px > 26) {
          stroke(ctx, trim.mid, 0.026, () => {
            for (let i = 0; i < 6; i++) {
              const y = 0.36 + i * 0.13;
              ctx.moveTo(-0.3, y - 0.05);
              ctx.quadraticCurveTo(0, y + 0.06, 0.3, y - 0.05);
            }
          });
        }
      });
      for (const side of [-1, 1]) {
        paint(ctx, look.ink, () => ctx.ellipse(side * 0.1, 0.27, 0.026, 0.055, side * 0.3, 0, TAU));
        if (ornament > 0.4) {
          stroke(ctx, trim.mid, 0.026, () => {
            ctx.moveTo(side * 0.16, -0.42);
            ctx.quadraticCurveTo(side * 0.34, -0.52, side * 0.5, -0.36);
          });
        }
      }
    },
    over: (look) => {
      const { ctx, trim, px } = look;
      for (const side of [-1, 1]) {
        stroke(ctx, trim.mid, 0.07, () => ctx.arc(side * 0.32, -0.16, 0.17, 0, TAU));
        if (px > 26) for (let i = 0; i < 8; i++) disc(ctx, trim.deep, side * 0.32 + Math.cos((i / 8) * TAU) * 0.17, -0.16 + Math.sin((i / 8) * TAU) * 0.17, 0.016);
      }
      foreheadGem(look, -0.42, 0.06);
    },
  },
  jester: {
    body: FACE.map(([x, y, sharp]): Knot => (sharp ? [x * 0.92, y * 0.86 + 0.12, 1] : [x * 0.92, y * 0.86 + 0.12])), eye: eyeAt(-0.07, 0.02, 0.76), top: 1.5, low: 1.15, wide: 1.36,
    behind: (look) => {
      const { ctx, left, right, accent, gap } = look;
      const horn: Knots = [[0.02, -0.4, 1], [0.24, -0.86], [0.78, -1.16], [1.2, -0.86], [1.26, -0.4, 1], [1.04, -0.6], [0.78, -0.48], [0.66, -0.12], [0.62, 0.3, 1]];
      const middle: Knots = [[-0.42, -0.3, 1], [-0.36, -0.86], [-0.02, -1.42, 1], [0.36, -0.86], [0.42, -0.3, 1]];
      for (const [knots, tone] of [[flip(horn), right], [horn, left], [middle, accent]] as const) {
        cut(ctx, tone.mid, gap, () => spline(ctx, knots));
        clipped(ctx, () => spline(ctx, knots), () => {
          ctx.globalAlpha = 0.6;
          stroke(ctx, tone.deep, 0.16, () => {
            if (knots === middle) {
              ctx.moveTo(0.36, -0.2);
              ctx.quadraticCurveTo(0.34, -0.9, 0, -1.4);
            } else {
              const s = knots === horn ? 1 : -1;
              ctx.moveTo(s * 1.26, -0.42);
              ctx.bezierCurveTo(s * 1.0, -0.66, s * 0.7, -0.5, s * 0.62, 0.3);
            }
          });
          ctx.globalAlpha = 1;
        });
      }
      drawBell(look, 1.26, -0.36);
      drawBell(look, -1.26, -0.36);
      drawBell(look, -0.02, -1.46);
    },
    detail: (look) => {
      const { ctx, accent, trim } = look;
      drawNose(look, 0.02, 0.36, 0.1);
      drawLips(look, 0.56, 1.25, accent);
      for (const side of [-1, 1]) {
        paint(ctx, side < 0 ? look.right.mid : look.left.mid, () => spline(ctx, [[side * 0.32, -0.36, 1], [side * 0.39, -0.16, 1], [side * 0.32, -0.08, 1], [side * 0.25, -0.16, 1]]));
        paint(ctx, side < 0 ? look.right.mid : look.left.mid, () => spline(ctx, [[side * 0.32, 0.46, 1], [side * 0.39, 0.22, 1], [side * 0.32, 0.12, 1], [side * 0.25, 0.22, 1]]));
        disc(ctx, trim.mid, side * 0.32, 0.52, 0.026);
      }
    },
    over: (look) => {
      const { ctx, trim, gap } = look;
      cut(ctx, trim.mid, gap, () => spline(ctx, [[-0.64, -0.2, 1], [-0.4, -0.5], [0, -0.62], [0.4, -0.5], [0.64, -0.2, 1], [0.6, -0.06, 1], [0.3, -0.32], [0, -0.4], [-0.3, -0.32], [-0.6, -0.06, 1]]), 0.03);
      for (const x of [-0.42, -0.21, 0, 0.21, 0.42]) drawGem(look, x, -0.52 + x * x * 0.95, 0.036, look.accent);
    },
  },
  sun: {
    body: ROUND, eye: eyeAt(-0.09, -0.06, 0.72), top: 1.08, low: 1.08, wide: 1.08,
    behind: (look) => {
      const { ctx, left, right, accent, gap } = look;
      const rays = 16;
      for (let i = 0; i < rays; i++) {
        const long = i % 2 === 0;
        ctx.save();
        ctx.rotate(((i + 0.5) / rays) * TAU);
        const tone = Math.cos(((i + 0.5) / rays) * TAU - Math.PI / 2) < 0 ? left : right;
        cut(ctx, long ? tone.mid : accent.mid, gap, () =>
          spline(ctx, long ? [[-0.13, -0.5, 1], [-0.08, -0.72], [-0.05, -0.9], [0.05, -1.1, 1], [0.06, -0.84], [0.1, -0.68], [0.13, -0.5, 1]] : [[-0.1, -0.5, 1], [0, -0.92, 1], [0.1, -0.5, 1]]), 0.036);
        ctx.restore();
      }
    },
    detail: (look) => {
      const { ctx, accent, trim, ornament } = look;
      drawNose(look, -0.06, 0.18, 0.08);
      drawLips(look, 0.35, 0.72, accent);
      stroke(ctx, trim.mid, 0.03, () => {
        for (const side of [-1, 1]) {
          ctx.moveTo(side * 0.1, -0.2);
          ctx.quadraticCurveTo(side * 0.26, -0.33, side * 0.46, -0.2);
        }
      });
      if (ornament > 0.35) {
        for (const side of [-1, 1]) {
          for (let i = 0; i < 5; i++) disc(ctx, trim.mid, side * (0.36 + Math.cos(i * 1.26) * 0.055), 0.16 + Math.sin(i * 1.26) * 0.055, 0.02);
        }
      }
    },
    over: (look) => foreheadGem(look, -0.36, 0.06),
  },
  hat: {
    body: JAW, eye: eyeAt(-0.08, -0.1, 0.72, 1.1), top: 1.4, low: 0.9, wide: 1.1,
    behind: (look) => {
      const { ctx, gap, plume, accent } = look;
      ctx.save();
      ctx.translate(0.5, -0.62);
      for (const [turn, long, tone] of [[0.95, 0.95, look.plume2], [0.55, 1.05, plume]] as const) {
        ctx.save();
        ctx.rotate(turn);
        drawFeather(look, long * (0.7 + 0.36 * look.feathers), 0.15, 0.3, tone);
        ctx.restore();
      }
      ctx.restore();
      cut(ctx, accent.deep, gap, () => spline(ctx, [[-0.6, -0.5, 1], [-0.44, -0.98], [0, -1.16], [0.44, -0.98], [0.6, -0.5, 1]]));
    },
    detail: (look) => {
      const { ctx, trim } = look;
      drawNose(look, -0.08, 0.24, 0.13);
      stroke(ctx, look.right.deep, 0.03, () => {
        ctx.moveTo(-0.42, 0.3);
        ctx.quadraticCurveTo(0, 0.44, 0.42, 0.3);
      });
      drawScrolls(look, 0.75, 0.24, 0.52);
      stroke(ctx, trim.mid, 0.03, () => {
        for (const side of [-1, 1]) {
          ctx.moveTo(side * 0.12, -0.24);
          ctx.quadraticCurveTo(side * 0.28, -0.34, side * 0.48, -0.22);
        }
      });
    },
    over: (look) => {
      const { ctx, trim, accent, gap, px } = look;
      const brim: Knots = [[-1.08, -0.94, 1], [-0.62, -0.72], [-0.2, -0.86], [0, -0.98], [0.2, -0.86], [0.62, -0.72], [1.08, -0.94, 1], [0.74, -0.48], [0, -0.36], [-0.74, -0.48]];
      cut(ctx, accent.mid, gap, () => spline(ctx, brim));
      const edge = () => {
        ctx.moveTo(-1.04, -0.91);
        ctx.bezierCurveTo(-0.6, -0.64, -0.3, -0.76, 0, -0.93);
        ctx.bezierCurveTo(0.3, -0.76, 0.6, -0.64, 1.04, -0.91);
      };
      clipped(ctx, () => spline(ctx, brim), () => stroke(ctx, trim.mid, 0.1, edge));
      if (px > 24) {
        for (let i = -8; i <= 8; i++) {
          const x = i * 0.105;
          disc(ctx, trim.light, x, -0.88 + 0.16 * Math.sin(Math.min(1, Math.abs(x) / 0.62) * Math.PI * 0.5) - Math.max(0, Math.abs(x) - 0.62) * 0.3, 0.02);
        }
      }
      drawGem(look, 0, -0.62, 0.08, look.left, 'lozenge');
    },
  },
};

const HEROES = ['face', 'half', 'jester', 'beak', 'hat', 'wings', 'sun'] as const;
const SMALLER = ['half', 'wings', 'cat', 'sun', 'beak', 'hat', 'jester'] as const;

function drawMask(look: Look, mask: Mask, stick: boolean, ribbons: boolean) {
  const { ctx, px, gap, ink, left, right, trim, ornament } = look;
  const eyes = [mask.eye, flip(mask.eye)];
  const holed = () => {
    spline(ctx, mask.body);
    for (const eye of eyes) spline(ctx, eye);
  };
  if (stick) {
    const pole = () => {
      ctx.moveTo(0.86, -0.1);
      ctx.lineTo(1.0, 1.0);
    };
    stroke(ctx, gap, 0.1, pole);
    stroke(ctx, trim.mid, 0.062, pole);
    stroke(ctx, trim.light, 0.016, () => {
      ctx.moveTo(0.85, -0.1);
      ctx.lineTo(0.985, 1.0);
    });
    cut(ctx, look.accent.mid, gap, () => ctx.arc(1.005, 1.04, 0.065, 0, TAU), 0.03);
  }
  if (ribbons) {
    const reach = Math.max(...mask.body.map(([x]) => x)) - 0.1;
    for (const side of stick ? [1] : [-1, 1]) {
      drawRibbon(look, side * (reach + 0.03), -0.18, side, 0.98, look.accent);
      if (!stick) drawRibbon(look, side * (reach - 0.1), -0.12, side, 0.66, look.plume2);
    }
  }
  mask.behind?.(look);

  // Lace along the edge
  if (ornament > 0.4 && px > 24) {
    const lace = lerpColor(look.pale, trim.mid, 0.15);
    const dots = along(mask.body, 0.105);
    ctx.fillStyle = gap;
    ctx.beginPath();
    for (const [x, y] of dots) {
      ctx.moveTo(x + 0.085, y);
      ctx.arc(x, y, 0.085, 0, TAU);
    }
    ctx.fill();
    ctx.fillStyle = lace;
    ctx.beginPath();
    for (const [x, y] of dots) {
      ctx.moveTo(x + 0.066, y);
      ctx.arc(x, y, 0.066, 0, TAU);
    }
    ctx.fill();
  }

  ctx.save();
  ctx.globalAlpha = 0.24;
  ctx.fillStyle = ink;
  ctx.translate(0.035, 0.07);
  ctx.beginPath();
  holed();
  ctx.fill('evenodd');
  ctx.restore();

  stroke(ctx, gap, 0.05, () => spline(ctx, mask.body));
  ctx.save();
  ctx.beginPath();
  holed();
  ctx.clip('evenodd');
  paint(ctx, left.mid, () => ctx.rect(-2, -2, 2, 4));
  paint(ctx, right.mid, () => ctx.rect(0, -2, 2, 4));
  drawPrint(look, look.print < 0.6 ? -1 : 1, look.print < 0.6 ? left : right, look.print < 0.6 ? right : left);
  mask.detail(look);
  // Rounded edge: shade on the right, light on the left
  ctx.globalAlpha = 0.4;
  ctx.save();
  ctx.translate(-0.04, -0.05);
  stroke(ctx, right.deep, 0.1, () => spline(ctx, mask.body));
  ctx.restore();
  ctx.globalAlpha = 1;
  if (ornament > 0.3) stroke(ctx, trim.mid, 0.1, () => spline(ctx, mask.body));
  for (const eye of eyes) stroke(ctx, trim.mid, 0.05 + 0.05 * ornament, () => spline(ctx, eye));
  ctx.restore();
  for (const eye of eyes) stroke(ctx, trim.deep, Math.max(0.014, 0.9 / px), () => spline(ctx, eye));

  if (ornament > 0.55 && px > 40) {
    ctx.fillStyle = trim.light;
    ctx.beginPath();
    for (const [x, y] of along(mask.body.map(([x, y, sharp]): Knot => (sharp ? [x * 0.975, y * 0.975, 1] : [x * 0.975, y * 0.975])), 0.085)) {
      ctx.moveTo(x + 0.014, y);
      ctx.arc(x, y, 0.014, 0, TAU);
    }
    ctx.fill();
  }
  mask.over?.(look);
}

/**
 * One of `kinds` numbers for every motif, so that close neighbours differ. A motif
 * looks only at its neighbours, so the layout has to reach past the canvas.
 */
function spreadKinds(items: readonly { x: number; y: number; r: number; roll: number; order: number }[], kinds: number): number[] {
  const wish = items.map(({ roll }) => Math.min(kinds - 1, Math.floor(roll * kinds)));
  return items.map((item, i) => {
    const near = items.flatMap((other, j) =>
      j !== i && Math.hypot(other.x - item.x, other.y - item.y) < (item.r + other.r) * 1.75 ? [j] : [],
    );
    if (!near.some((j) => wish[j] === wish[i] && items[j].order < item.order)) return wish[i];
    const taken = new Set(near.map((j) => wish[j]));
    for (let step = 1; step < kinds; step++) {
      const next = (wish[i] + step) % kinds;
      if (!taken.has(next)) return next;
    }
    return wish[i];
  });
}

// scheme-mode: semantic — bg cloth and eye holes, masks, feathers and ribbons from fgColors
export const masqueradeMasks: PatternGenerator = {
  name: 'masquerade-masks',
  displayName: 'Masquerade Masks',
  description:
    'Venetian carnival masks on a diamond cloth: feathered half masks, long beaks, jesters with bells, sun faces, cats and full faces under a tricorn hat, painted in halves with gems, lace and ribbons.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const maskSize = getParam(options, paramDefs, 'maskSize');
    const feathers = getParam(options, paramDefs, 'feathers');
    const ornament = getParam(options, paramDefs, 'ornament');
    const granularity = getParam(options, paramDefs, 'granularity');
    const places = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = [...new Set(withoutColor(visible.length ? visible : fgColors, bg))];
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.12) : color;
      return { mid, light: lerpColor(mid, pale, 0.4), deep: lerpColor(mid, ink, dark ? 0.6 : 0.36) };
    };
    const dyes = pool.length < 4 ? pool.flatMap((color) => [color, lerpColor(color, bg, 0.34), lerpColor(color, bg, 0.62)]) : pool;
    const tones = dyes.map(tone);
    const unit = Math.min(width, height) / granularity;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');

    // ── Cloth with large diamonds
    const clothColor = pool[Math.floor(places(0)() * pool.length)];
    const [cellX, cellY] = [0.2 * unit, 0.3 * unit];
    ctx.fillStyle = lerpColor(bg, clothColor, night ? 0.13 : 0.12);
    ctx.beginPath();
    const [cols, rows] = [Math.ceil(width / cellX / 2) + 1, Math.ceil(height / cellY / 2) + 1];
    for (let row = -rows; row <= rows; row++) {
      for (let i = -cols; i <= cols; i++) {
        const [x, y] = [width / 2 + i * cellX, height / 2 + row * cellY];
        ctx.moveTo(x, y - cellY / 2);
        ctx.lineTo(x + cellX / 2, y);
        ctx.lineTo(x, y + cellY / 2);
        ctx.lineTo(x - cellX / 2, y);
        ctx.closePath();
      }
    }
    ctx.fill();

    const trimBase = pool.length > 2 ? nearestHue(pool, 44) : contrastingColor(bg, [night ? pool[0] : ink], 1);
    // Lay out past the canvas too: the kind of a mask depends on its neighbours.
    const margin = 0.7 * unit;
    const [wide, tall] = [width + margin * 2, height + margin * 2];
    const laid = tossLayout(rand, {
      width: wide,
      height: tall,
      granularity: Math.min(wide, tall) / unit,
      gap: -0.004,
      tiers: [
        { radius: 0.25 * maskSize, jitter: 0.08 },
        { radius: 0.148 * maskSize, jitter: 0.12 },
        // Confetti turns into noise when the masks get small.
        ...(unit > 210 ? [{ radius: 0.044, jitter: 0.3, fill: 0.75 }] : []),
      ],
    }).map((item) => ({ ...item, x: item.x - margin, y: item.y - margin, rolls: Array.from({ length: 13 }, item.rand) }));
    const masks = laid.filter(({ tier }) => tier < 2).map((item) => ({ ...item, roll: item.rolls[0], order: item.rolls[12], item }));
    const kinds = spreadKinds(masks, HEROES.length);
    const names = new Map(masks.map(({ item }, i) => [item, (item.tier === 0 ? HEROES : SMALLER)[kinds[i]]]));
    const items = laid.filter(({ x, y, r }) => x > -r * 1.3 && x < width + r * 1.3 && y > -r * 1.3 && y < height + r * 1.3);

    for (const item of [...items].reverse()) {
      const { x, y, r, rotation, rand: own, rolls } = item;
      const [kindRoll, a, b, c, d, e, print, extra, hang] = rolls;
      const main = pick(tones, a);
      const far = (from: Tone, ratio: number) => tones.filter((candidate) => contrastRatio(candidate.mid, from.mid) >= ratio);
      const others = far(main, 1.3);
      const paleTone: Tone = { mid: lerpColor(pale, main.mid, 0.06), light: pale, deep: lerpColor(pale, ink, 0.3) };
      const canPale = contrastRatio(main.mid, pale) >= 1.5;
      const second = canPale && b < 0.45 ? paleTone : others.length ? pick(others, (b * 7) % 1) : { mid: main.light, light: pale, deep: main.deep };
      const clear = (candidate: Tone, ratio: number) =>
        [main.mid, second.mid, bg].every((color) => contrastRatio(candidate.mid, color) >= ratio);
      const trims = [tone(trimBase), paleTone, ...tones, tone(ink)];
      const trim = trims.find((candidate) => clear(candidate, 1.35)) ?? trims.find((candidate) => clear(candidate, 1.15)) ?? tone(contrastingColor(main.mid, [ink, pale], 1.8));
      const plume = pick(tones, c);
      const rest = tones.filter((candidate) => candidate !== plume);
      const plume2 = rest.length ? pick(rest, d) : plume;
      const accents = tones.filter((candidate) => candidate !== main && candidate !== second && contrastRatio(candidate.mid, trim.mid) >= 1.2);

      ctx.save();
      ctx.translate(x, y);
      const look: Look = {
        ctx, px: r, gap: bg, ink, pale, left: main, right: second, trim, plume, plume2,
        accent: accents.length ? pick(accents, e) : main,
        feathers, ornament, print, random: own,
      };
      const name = names.get(item);
      if (!name) {
        ctx.scale(r, r);
        ctx.rotate(rotation);
        if (kindRoll < 0.34) {
          ctx.translate(0, 1);
          drawFeather(look, 2, 0.34, (extra - 0.5) * 0.7, plume, extra < 0.4 ? look.accent : undefined);
        } else if (kindRoll < 0.62) {
          drawGem(look, 0, 0, 0.42, main, extra < 0.4 ? 'drop' : extra < 0.7 ? 'lozenge' : 'oval');
        } else {
          for (let i = 0; i < 3; i++) {
            const a1 = i * 2.2 + extra;
            ctx.save();
            ctx.translate(Math.cos(a1) * 0.55, Math.sin(a1) * 0.55);
            ctx.rotate(i * 1.3);
            paint(ctx, [main, plume, look.accent][i].mid, () => spline(ctx, [[0, -0.34, 1], [0.21, 0, 1], [0, 0.34, 1], [-0.21, 0, 1]]));
            ctx.restore();
          }
        }
        ctx.restore();
        continue;
      }
      const mask = MASKS[name];
      const light = name === 'half' || name === 'wings' || name === 'cat';
      const stick = light && name !== 'cat' && extra < 0.3;
      const ribbons = light && !stick ? hang < 0.75 : name === 'beak' && hang < 0.7;
      const low = Math.max(mask.low, stick ? 1.05 : ribbons ? 0.95 : 0);
      const half = Math.max((mask.top + low) / 2, mask.wide * 0.94);
      const scale = (r * 1.04) / half;
      look.px = scale;
      ctx.rotate((rotation / TAU - 0.5) * 0.8);
      ctx.scale(scale, scale);
      ctx.translate(0, (mask.top - low) / 2);
      drawMask(look, mask, stick, ribbons);
      ctx.restore();
    }
  },
};
