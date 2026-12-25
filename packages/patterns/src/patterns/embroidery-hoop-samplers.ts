import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hoopSize', label: 'Hoop Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stitchDetail', label: 'Stitch Detail (coarse to fine)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'threads', label: 'Threads and Needles', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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
/** Everything a stitched picture needs. One length unit is the hoop's inner radius. */
interface Work {
  ctx: Ctx;
  px: number;
  cloth: string;
  /** Distance between two threads of satin stitch. */
  gauge: number;
  /** Threads that show on this cloth, the first one strongest. */
  yarn: readonly Tone[];
  green: Tone;
  outline: Tone;
  random: Rand;
}

// ── Stitches ────────────────────────────────────────────────────────────────

/** A shape filled with satin stitch: threads side by side, with a sheen across them. */
function satin({ ctx, px, gauge, cloth }: Work, knots: readonly Knot[], tone: Tone, angle: number, sheen = 0) {
  const xs = knots.map(([x]) => x);
  const ys = knots.map(([, y]) => y);
  const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const reach = Math.max(...knots.map(([x, y]) => Math.hypot(x - cx, y - cy))) * 1.12;
  const outline = () => spline(ctx, knots);
  stroke(ctx, cloth, 0.022, outline);
  paint(ctx, tone.mid, outline);
  if (px < 26) return;
  clipped(ctx, outline, () => {
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const count = Math.ceil(reach / gauge);
    stroke(ctx, tone.light, gauge * 0.42, () => {
      for (let i = -count; i <= count; i++) {
        const x = (i + 0.5) * gauge;
        const shift = (((i * 7) % 5) / 5 - 0.4 + sheen) * reach * 0.4;
        ctx.moveTo(x, shift - reach * 0.3);
        ctx.lineTo(x, shift + reach * 0.22);
      }
    });
    stroke(ctx, tone.deep, Math.max(gauge * 0.24, 0.7 / px), () => {
      for (let i = -count; i <= count; i++) {
        ctx.moveTo(i * gauge, -reach);
        ctx.lineTo(i * gauge, reach);
      }
    });
  });
}

/** Leaf in fishbone stitch, from its foot at (x, y). */
function leaf(work: Work, x: number, y: number, long: number, turn: number, tone: Tone, plump = 0.3) {
  const { ctx, px, gauge, cloth } = work;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  const w = long * plump;
  const outline = () => spline(ctx, [[0, 0, 1], [long * 0.35, -w], [long * 0.75, -w * 0.62], [long, 0, 1], [long * 0.75, w * 0.62], [long * 0.35, w]]);
  stroke(ctx, cloth, 0.022, outline);
  paint(ctx, tone.mid, outline);
  if (px * long > 9) {
    clipped(ctx, outline, () => {
      paint(ctx, tone.light, () => ctx.rect(0, -w * 1.2, long, w * 1.2));
      const step = Math.max(gauge * 1.1, 2.2 / px);
      stroke(ctx, tone.deep, Math.max(step * 0.22, 0.65 / px), () => {
        for (let t = -w; t < long; t += step) {
          ctx.moveTo(t, 0);
          ctx.lineTo(t + w * 1.1, -w * 1.2);
          ctx.moveTo(t, 0);
          ctx.lineTo(t + w * 1.1, w * 1.2);
        }
        ctx.moveTo(0, 0);
        ctx.lineTo(long, 0);
      });
    });
  }
  ctx.restore();
}

type Path = readonly (readonly [number, number])[];

/** Points at equal steps on a smooth open line, with the direction there. */
function walk(path: Path, step: number): { x: number; y: number; turn: number }[] {
  const dense: [number, number][] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const [p0, p1, p2, p3] = [path[Math.max(0, i - 1)], path[i], path[i + 1], path[Math.min(path.length - 1, i + 2)]];
    for (let s = 0; s < 12; s++) {
      const t = s / 12;
      const at = (k: 0 | 1) =>
        0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t ** 3);
      dense.push([at(0), at(1)]);
    }
  }
  dense.push([path[path.length - 1][0], path[path.length - 1][1]]);
  const result: { x: number; y: number; turn: number }[] = [];
  let next = 0;
  let walked = 0;
  for (let i = 0; i < dense.length - 1; i++) {
    const [a, b] = [dense[i], dense[i + 1]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next <= walked + length && length > 0) {
      const t = (next - walked) / length;
      result.push({ x: mix(a[0], b[0], t), y: mix(a[1], b[1], t), turn: Math.atan2(b[1] - a[1], b[0] - a[0]) });
      next += step;
    }
    walked += length;
  }
  return result;
}

/** Stem stitch: a twisted line of slanting threads. */
function stem(work: Work, path: Path, tone: Tone, width = 0.045) {
  const { ctx, px } = work;
  const points = walk(path, Math.max(0.045, 3.2 / px));
  stroke(ctx, tone.mid, Math.max(width, 1.3 / px), () => points.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
  if (px * width < 2) return;
  stroke(ctx, tone.deep, Math.max(0.01, 0.7 / px), () => {
    for (const { x, y, turn } of points) {
      const [dx, dy] = [Math.cos(turn + 0.7) * width * 0.6, Math.sin(turn + 0.7) * width * 0.6];
      ctx.moveTo(x - dx, y - dy);
      ctx.lineTo(x + dx, y + dy);
    }
  });
}

/** Chain stitch: loops that sit in one another. */
function chain(work: Work, path: Path, tone: Tone, size = 0.075) {
  const { ctx, px } = work;
  const step = Math.max(size, 5 / px);
  const points = walk(path, step);
  stroke(ctx, tone.mid, Math.max(step * 0.24, 0.9 / px), () => {
    for (const { x, y, turn } of points) {
      ctx.moveTo(x + Math.cos(turn) * step * 0.62 + Math.cos(turn) * step * 0.1, y + Math.sin(turn) * step * 0.72);
      ctx.ellipse(x + Math.cos(turn) * step * 0.12, y + Math.sin(turn) * step * 0.12, step * 0.6, step * 0.3, turn, 0, TAU);
    }
  });
}

/** Separate straight stitches along a line. */
function running(work: Work, path: Path, tone: Tone, long = 0.075, width = 0.026) {
  const { ctx, px } = work;
  const step = Math.max(long, 4.5 / px) * 1.7;
  stroke(ctx, tone.mid, Math.max(width, 1.1 / px), () => {
    for (const { x, y, turn } of walk(path, step)) {
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(turn) * step * 0.52, y + Math.sin(turn) * step * 0.52);
    }
  });
}

const ring = (radius: number, from = 0, to = TAU): Path =>
  Array.from({ length: 25 }, (_, i) => [Math.cos(mix(from, to, i / 24)) * radius, Math.sin(mix(from, to, i / 24)) * radius] as const);

/** French knot: thread wound into a dot. */
function knot({ ctx, px, cloth }: Work, x: number, y: number, r: number, tone: Tone) {
  disc(ctx, cloth, x, y, r * 1.22);
  disc(ctx, tone.deep, x + r * 0.08, y + r * 0.14, r);
  disc(ctx, tone.mid, x, y, r * 0.96);
  if (px * r < 2.4) return;
  stroke(ctx, tone.light, r * 0.24, () => ctx.arc(x, y, r * 0.55, 2.6, 5.6));
  stroke(ctx, tone.deep, r * 0.18, () => ctx.arc(x, y, r * 0.3, 0.2, 3.4));
}

/** Star or snowflake of straight stitches. */
function spark({ ctx, px }: Work, x: number, y: number, r: number, tone: Tone, arms = 4) {
  stroke(ctx, tone.mid, Math.max(r * 0.2, 1 / px), () => {
    for (let i = 0; i < arms; i++) {
      const a = (i / arms) * Math.PI + Math.PI / 2;
      const reach = i % 2 ? r * 0.6 : r;
      ctx.moveTo(x - Math.cos(a) * reach, y - Math.sin(a) * reach);
      ctx.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
    }
  });
}

function daisy(work: Work, x: number, y: number, r: number, petals: number, tone: Tone, heart: Tone, plump = 0.3) {
  const { ctx } = work;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * TAU + 0.3;
    ctx.save();
    ctx.translate(x + Math.cos(a) * r * 0.24, y + Math.sin(a) * r * 0.24);
    ctx.rotate(a);
    const [l, w] = [r * 0.76, r * plump];
    satin(work, [[0, 0, 1], [l * 0.45, -w * 0.72], [l * 0.88, -w * 0.62], [l, 0], [l * 0.88, w * 0.62], [l * 0.45, w * 0.72]], tone, Math.PI / 2, 0.3);
    ctx.restore();
  }
  disc(ctx, heart.deep, x, y, r * 0.31);
  for (let i = 0; i < 7; i++) knot(work, x + (i ? Math.cos(i * 1.047) * r * 0.2 : 0), y + (i ? Math.sin(i * 1.047) * r * 0.2 : 0), r * 0.105, heart);
}

/** Rose of woven rings. */
function rose(work: Work, x: number, y: number, r: number, tone: Tone) {
  const { ctx, cloth, px } = work;
  disc(ctx, cloth, x, y, r * 1.05);
  disc(ctx, tone.mid, x, y, r);
  if (px * r < 7) return;
  for (const [ringR, color, width] of [[0.84, tone.deep, 0.1], [0.68, tone.light, 0.2], [0.5, tone.deep, 0.1], [0.36, tone.light, 0.16], [0.2, tone.deep, 0.14]] as const) {
    stroke(ctx, color, r * width, () => {
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU + ringR * 5;
        ctx.moveTo(x + Math.cos(a) * r * ringR, y + Math.sin(a) * r * ringR);
        ctx.arc(x, y, r * ringR, a, a + 0.95);
      }
    });
  }
  disc(ctx, tone.deep, x, y, r * 0.09);
}

const oval = (x: number, y: number, rx: number, ry = rx): Knot[] =>
  Array.from({ length: 8 }, (_, i) => [x + Math.cos((i / 8) * TAU) * rx, y + Math.sin((i / 8) * TAU) * ry]);

// ── Pictures ────────────────────────────────────────────────────────────────

type Picture = (work: Work) => void;

const bouquet: Picture = (work) => {
  const { yarn, green, random } = work;
  const [a, b, c] = yarn;
  const lean = (random() - 0.5) * 0.12;
  for (const [x, y] of [[-0.42, -0.2], [0.02, -0.42], [0.44, -0.16], [-0.62, 0.12], [0.62, 0.16], [0.22, -0.02], [-0.18, 0.02]]) {
    stem(work, [[0.02, 0.8], [x * 0.18 + lean, 0.42], [x * 0.75, y * 0.5 + 0.1], [x, y]], green);
  }
  for (const [x, y, turn, long] of [[-0.12, 0.3, -2.6, 0.34], [0.14, 0.3, -0.5, 0.36], [-0.3, 0.12, 2.8, 0.3], [0.34, 0.1, 0.1, 0.28], [-0.04, 0.02, -1.9, 0.24], [0.1, -0.14, -0.9, 0.24]]) {
    leaf(work, x, y, long, turn, green);
  }
  daisy(work, 0.02, -0.42, 0.31, 9, a, b);
  rose(work, -0.45, -0.22, 0.2, b);
  rose(work, 0.46, -0.18, 0.18, c);
  daisy(work, 0.18, 0.02, 0.17, 6, c, a, 0.36);
  for (const [x, y] of [[-0.62, 0.12], [-0.7, 0.03], [-0.54, 0.02], [0.62, 0.16], [0.72, 0.08], [0.55, 0.06], [-0.2, 0.0], [-0.26, -0.08]]) knot(work, x, y, 0.045, a);
  // Bow
  satin(work, [[0.02, 0.56, 1], [-0.24, 0.42], [-0.3, 0.6], [-0.18, 0.68]], b, 0.3);
  satin(work, [[0.02, 0.56, 1], [0.26, 0.42], [0.32, 0.6], [0.2, 0.68]], b, -0.3);
  knot(work, 0.02, 0.56, 0.06, c);
};

const bird: Picture = (work) => {
  const { ctx, yarn, green, outline } = work;
  const [a, b, c] = yarn;
  stem(work, [[-0.86, 0.42], [-0.4, 0.34], [0.1, 0.44], [0.5, 0.3], [0.84, 0.34]], outline, 0.07);
  stem(work, [[0.32, 0.38], [0.48, 0.12], [0.66, -0.06]], outline, 0.045);
  stem(work, [[-0.5, 0.36], [-0.62, 0.58], [-0.6, 0.72]], outline, 0.045);
  // Tail, body, wing
  satin(work, [[-0.22, 0.0, 1], [-0.5, 0.16], [-0.76, 0.42], [-0.64, 0.5], [-0.4, 0.4], [-0.08, 0.2, 1]], b, 0.9);
  satin(work, [[-0.3, 0.08], [-0.26, -0.2], [0.0, -0.46], [0.14, -0.62], [0.36, -0.62], [0.46, -0.42], [0.42, -0.1], [0.26, 0.2], [0.0, 0.3], [-0.2, 0.24]], a, 0.5);
  satin(work, [[0.42, -0.24], [0.42, -0.06], [0.26, 0.2], [0.04, 0.28], [0.14, 0.02], [0.28, -0.14]], c, 1.0);
  satin(work, [[0.12, -0.24], [0.1, 0.02], [-0.12, 0.16], [-0.42, 0.18, 1], [-0.24, -0.02], [-0.08, -0.24]], b, 1.3, 0.2);
  running(work, [[0.04, -0.16], [-0.04, 0.02], [-0.24, 0.12]], c, 0.05, 0.022);
  satin(work, [[0.45, -0.5, 1], [0.64, -0.43, 1], [0.45, -0.38, 1]], c, 0);
  knot(work, 0.3, -0.46, 0.045, outline);
  stroke(ctx, outline.mid, 0.026, () => {
    ctx.moveTo(0.06, 0.28);
    ctx.lineTo(0.08, 0.42);
    ctx.moveTo(0.16, 0.25);
    ctx.lineTo(0.19, 0.4);
  });
  for (const [x, y, turn, long] of [[-0.72, 0.38, -2.2, 0.24], [-0.5, 0.36, -1.9, 0.22], [0.54, 0.02, -0.4, 0.26], [0.64, -0.04, -1.5, 0.26], [0.7, 0.32, 0.7, 0.22], [0.44, 0.32, 1.3, 0.24], [-0.2, 0.36, 1.7, 0.24], [-0.62, 0.6, 2.4, 0.2]]) {
    leaf(work, x, y, long, turn, green, 0.32);
  }
  for (const [x, y] of [[0.5, 0.12], [-0.6, 0.76], [-0.5, 0.7], [0.12, 0.6], [0.02, 0.56], [0.78, 0.22]]) knot(work, x, y, 0.05, a);
};

const moon: Picture = (work) => {
  const { yarn, green } = work;
  const [a, b, c] = yarn;
  chain(work, ring(0.82, 0.95 * Math.PI, 2.05 * Math.PI), c, 0.07);
  satin(work, [[0.2, -0.66, 1], [-0.24, -0.5], [-0.42, -0.08], [-0.24, 0.34], [0.2, 0.5, 1], [0.0, 0.24], [-0.08, -0.08], [0.0, -0.4]], a, 1.35, 0.1);
  for (const [x, y, r] of [[0.42, -0.34, 0.15], [0.28, 0.04, 0.1], [0.6, -0.02, 0.09], [-0.62, -0.32, 0.09], [0.08, -0.12, 0.06], [-0.6, 0.02, 0.06]]) spark(work, x, y, r, b);
  for (const [x, y] of [[0.24, -0.24], [0.56, -0.56], [-0.5, -0.56], [0.44, 0.16], [-0.72, -0.14]]) knot(work, x, y, 0.03, c);
  for (const side of [-1, 1]) {
    stem(work, [[0, 0.76], [side * 0.3, 0.7], [side * 0.56, 0.5], [side * 0.66, 0.28]], green);
    for (const [x, y, turn] of [[0.2, 0.73, 0.5], [0.24, 0.71, -0.9], [0.4, 0.64, 0.3], [0.43, 0.61, -1.2], [0.55, 0.5, 0.05], [0.58, 0.45, -1.7], [0.66, 0.3, -1.3]]) {
      leaf(work, side * x, y, 0.2, side > 0 ? turn : Math.PI - turn, green, 0.32);
    }
  }
  daisy(work, 0, 0.72, 0.15, 7, c, a, 0.34);
};

const mushrooms: Picture = (work) => {
  const { yarn, green, random } = work;
  const [a, b, c] = yarn;
  const grow = (x: number, base: number, s: number, cap: Tone, foot: Tone, spots: Tone) => {
    const k = (px: number, py: number, sharp?: 1): Knot => (sharp ? [x + px * s, base + py * s, 1] : [x + px * s, base + py * s]);
    satin(work, [k(-0.13, -0.62), k(0.13, -0.62), k(0.12, -0.3), k(0.2, 0.0), k(0, 0.05), k(-0.2, 0.0), k(-0.12, -0.3)], foot, 0);
    satin(work, [k(-0.24, -0.58), k(0, -0.5), k(0.24, -0.58), k(0.14, -0.66), k(-0.14, -0.66)], cap, 0.4);
    satin(work, [k(-0.56, -0.56, 1), k(-0.44, -0.98), k(0, -1.2), k(0.44, -0.98), k(0.56, -0.56, 1), k(0.28, -0.66), k(0, -0.69), k(-0.28, -0.66)], cap, 0.12, -0.2);
    for (const [dx, dy, r] of [[-0.27, -0.82, 0.075], [0.02, -1.0, 0.085], [0.3, -0.8, 0.075], [0.04, -0.78, 0.055], [-0.1, -1.08, 0.04]]) knot(work, x + dx * s, base + dy * s, r * s, spots);
  };
  grow(0.44, 0.5, 0.62, b, c, a);
  grow(-0.5, 0.54, 0.5, c, b, a);
  grow(-0.06, 0.56, 1, a, c, yarn[3] ?? c);
  for (let i = 0; i < 15; i++) {
    const x = -0.7 + i * 0.1;
    const y = 0.6 + Math.abs(x) * -0.04;
    stem(work, [[x, y], [x + (random() - 0.5) * 0.1, y - 0.12 - random() * 0.12]], green, 0.03);
  }
  chain(work, [[-0.74, 0.6], [-0.3, 0.68], [0.2, 0.67], [0.74, 0.58]], green, 0.07);
  for (const [x, y] of [[-0.7, -0.1], [0.7, -0.2], [0.6, -0.42], [-0.62, -0.3]]) spark(work, x, y, 0.055, b);
  for (const [x, y] of [[-0.34, 0.76], [0.08, 0.8], [0.42, 0.74]]) knot(work, x, y, 0.035, a);
};

const moth: Picture = (work) => {
  const { ctx, yarn, outline, green } = work;
  const [a, b, c] = yarn;
  for (const s of [-1, 1]) {
    const m = (knots: readonly Knot[]): Knot[] => knots.map(([x, y, sharp]) => (sharp ? [x * s, y, 1] : [x * s, y]));
    satin(work, m([[0.05, 0.06, 1], [0.3, 0.12], [0.5, 0.3], [0.4, 0.56], [0.22, 0.62], [0.08, 0.36]]), b, s * -0.5);
    satin(work, m([[0.05, -0.18, 1], [0.32, -0.52], [0.72, -0.6, 1], [0.76, -0.24], [0.54, 0.08], [0.2, 0.12, 1]]), a, s * 0.9);
    satin(work, m([[0.6, -0.54], [0.74, -0.52, 1], [0.76, -0.24], [0.6, -0.02], [0.6, -0.28]]), c, s * 1.4);
    knot(work, s * 0.42, -0.2, 0.08, c);
    disc(ctx, outline.mid, s * 0.42, -0.2, 0.034);
    knot(work, s * 0.28, 0.36, 0.05, a);
    running(work, [[s * 0.12, -0.12], [s * 0.3, -0.36], [s * 0.6, -0.5]], c, 0.05, 0.02);
    chain(work, [[s * 0.03, -0.34], [s * 0.1, -0.54], [s * 0.26, -0.68]], outline, 0.05);
    stem(work, [[s * 0.1, 0.82], [s * 0.4, 0.78], [s * 0.68, 0.52]], green, 0.035);
    for (const [x, y, turn] of [[0.36, 0.78, -0.9], [0.5, 0.71, -0.9], [0.6, 0.62, -1.1], [0.67, 0.52, -1.0]]) leaf(work, s * x, y, 0.15, s > 0 ? turn : Math.PI - turn, green, 0.34);
  }
  satin(work, [[0, -0.36], [0.075, -0.24], [0.06, 0.1], [0.05, 0.42], [0, 0.54], [-0.05, 0.42], [-0.06, 0.1], [-0.075, -0.24]], outline, Math.PI / 2);
  for (const y of [-0.8, 0.82]) knot(work, 0, y, 0.045, a);
  for (const s of [-1, 1]) spark(work, s * 0.44, -0.76, 0.05, b);
};

const hills: Picture = (work) => {
  const { yarn, green, ctx } = work;
  const [a, b, c, d = c] = yarn;
  clipped(ctx, () => ctx.arc(0, 0, 0.86, 0, TAU), () => {
    for (let i = 0; i < 15; i++) {
      const t = Math.PI * (1.02 + (i / 14) * 0.96);
      const [x, y] = [Math.cos(t), Math.sin(t)];
      running(work, [[x * 0.42 - 0.06, y * 0.42 - 0.1], [x * (i % 2 ? 0.62 : 0.76) - 0.06, y * (i % 2 ? 0.62 : 0.76) - 0.1]], a, 0.07, 0.03);
    }
    satin(work, oval(-0.06, -0.1, 0.31), a, 0.6);
    satin(work, [[-1.0, 0.1, 1], [-0.6, -0.14], [-0.2, 0.08], [0.1, 0.3], [0.1, 0.9, 1], [-1.0, 0.9, 1]], d, 0.5);
    satin(work, [[1.0, -0.02, 1], [0.66, -0.12], [0.3, 0.06], [-0.2, 0.34], [-0.2, 0.9, 1], [1.0, 0.9, 1]], b, -0.5);
    satin(work, [[-1.0, 0.44, 1], [-0.5, 0.3], [0.0, 0.42], [0.5, 0.36], [1.0, 0.48, 1], [1, 1, 1], [-1, 1, 1]], green, 1.2);
    for (const [y, tone] of [[0.52, c], [0.66, a]] as const) running(work, [[-0.9, y], [-0.3, y + 0.02], [0.3, y - 0.02], [0.9, y + 0.02]], tone, 0.06);
  });
  // Cottage
  satin(work, [[0.26, 0.34, 1], [0.26, 0.12, 1], [0.58, 0.12, 1], [0.58, 0.34, 1]], c, 0);
  satin(work, [[0.18, 0.14, 1], [0.42, -0.1, 1], [0.66, 0.14, 1]], a, 0.7);
  stroke(ctx, b.deep, 0.05, () => {
    ctx.moveTo(0.42, 0.32);
    ctx.lineTo(0.42, 0.22);
  });
  for (const [x, y, s] of [[-0.56, 0.38, 1], [-0.34, 0.42, 0.8]]) {
    stem(work, [[x, y + 0.04], [x, y - 0.16 * s]], b, 0.04);
    satin(work, [[x, y - 0.52 * s, 1], [x + 0.13 * s, y - 0.2 * s], [x, y - 0.06 * s], [x - 0.13 * s, y - 0.2 * s]], green, 0.4);
  }
  chain(work, ring(0.87), c, 0.075);
};

const berryWreath: Picture = (work) => {
  const { yarn, green } = work;
  const [a, b, c] = yarn;
  stem(work, ring(0.6, -1.3, 4.6), green, 0.045);
  for (let i = 0; i < 18; i++) {
    const t = -1.2 + (i / 18) * 5.8;
    const inside = i % 2 === 0;
    leaf(work, Math.cos(t) * 0.6, Math.sin(t) * 0.6, inside ? 0.18 : 0.23, t + (inside ? 2.3 : 0.6), green, 0.32);
  }
  for (const [t, size] of [[0.35, 1], [1.9, 0.86], [3.3, 1], [4.4, 0.8], [5.6, 0.86]]) {
    const [x, y] = [Math.cos(t) * 0.62, Math.sin(t) * 0.62];
    const s = 0.17 * size;
    satin(work, [[x - s, y - s * 0.55], [x, y - s * 0.9], [x + s, y - s * 0.55], [x + s * 0.72, y + s * 0.45], [x, y + s * 1.25], [x - s * 0.72, y + s * 0.45]], a, 0.5);
    for (const [dx, dy] of [[-0.45, -0.2], [0.1, -0.1], [0.5, -0.25], [-0.2, 0.4], [0.3, 0.4]]) knot(work, x + dx * s, y + dy * s, 0.02, b);
    for (const turn of [-2.6, -1.57, -0.5]) leaf(work, x, y - s * 0.7, s * 0.8, turn, green, 0.34);
  }
  for (const t of [1.1, 2.6, 3.9, 5.0]) daisy(work, Math.cos(t) * 0.61, Math.sin(t) * 0.61, 0.13, 6, c, b, 0.38);
  // Heart in the middle
  satin(work, [[0, -0.12, 1], [0.13, -0.24], [0.27, -0.1], [0.17, 0.1], [0, 0.26, 1], [-0.17, 0.1], [-0.27, -0.1], [-0.13, -0.24]], b, 0.5);
  running(work, [[0, -0.22], [0.17, -0.34], [0.38, -0.12], [0.22, 0.18], [0, 0.38], [-0.22, 0.18], [-0.38, -0.12], [-0.17, -0.34], [0, -0.22]], a, 0.05, 0.022);
};

const fish: Picture = (work) => {
  const { yarn, outline, green } = work;
  const [a, b, c] = yarn;
  satin(work, [[-0.4, 0.0, 1], [-0.66, -0.3], [-0.8, -0.28], [-0.72, 0.0], [-0.8, 0.3], [-0.64, 0.3]], b, 1.57);
  satin(work, [[-0.14, -0.3, 1], [0.1, -0.52], [0.34, -0.42], [0.36, -0.22, 1]], b, 0.2);
  satin(work, [[-0.46, 0.0], [-0.2, -0.28], [0.18, -0.34], [0.54, -0.18], [0.7, 0.04], [0.5, 0.22], [0.16, 0.32], [-0.2, 0.26]], a, 0.2);
  satin(work, [[0.38, -0.27], [0.56, -0.17], [0.7, 0.04], [0.52, 0.2], [0.38, 0.26], [0.46, 0.0]], c, 1.4);
  for (const [x, half] of [[0.2, 0.2], [0.02, 0.2], [-0.16, 0.15]]) chain(work, [[x - 0.05, -half], [x + 0.06, 0], [x - 0.05, half]], c, 0.055);
  satin(work, [[0.14, 0.08, 1], [-0.06, 0.24], [-0.02, 0.36], [0.16, 0.24]], b, 0.9);
  knot(work, 0.53, -0.03, 0.05, outline);
  for (const [y, tone] of [[0.52, b], [0.66, c]] as const) {
    chain(work, Array.from({ length: 13 }, (_, i) => [-0.62 + i * 0.105, y + Math.sin(i * 1.5) * 0.045] as const), tone, 0.06);
  }
  for (const [x, y, r] of [[0.68, -0.32, 0.05], [0.58, -0.5, 0.035], [0.7, -0.52, 0.028]]) knot(work, x, y, r, b);
  stem(work, [[-0.6, 0.48], [-0.68, 0.1], [-0.56, -0.16]].map(([x, y]) => [x - 0.1, y + 0.05] as const), green, 0.035);
  for (const [x, y] of [[-0.2, -0.62], [0.1, -0.72], [-0.46, -0.52]]) spark(work, x, y, 0.06, c);
};

// Small hoops
const oneFlower: Picture = (work) => {
  const { yarn, green } = work;
  stem(work, [[0.04, 0.78], [-0.04, 0.4], [0, 0.0]], green, 0.06);
  leaf(work, -0.02, 0.44, 0.44, -2.6, green);
  leaf(work, 0.0, 0.54, 0.46, -0.5, green);
  daisy(work, 0, -0.2, 0.52, 8, yarn[0], yarn[1], 0.32);
};
const sprig: Picture = (work) => {
  const { yarn, green } = work;
  stem(work, [[-0.3, 0.72], [-0.12, 0.2], [0.12, -0.3], [0.26, -0.7]], green, 0.05);
  for (const [x, y, turn] of [[-0.24, 0.5, -2.8], [-0.2, 0.44, 0.1], [-0.12, 0.2, -2.7], [-0.06, 0.1, 0.0], [0.03, -0.12, -2.6], [0.07, -0.2, -0.1], [0.16, -0.4, -2.5], [0.18, -0.46, -0.3]]) leaf(work, x, y, 0.4, turn, green, 0.3);
  for (const [x, y] of [[0.26, -0.74], [0.5, 0.26], [-0.5, -0.36]]) knot(work, x, y, 0.08, yarn[0]);
};
const oneMushroom: Picture = (work) => {
  const { yarn, green } = work;
  satin(work, [[-0.15, -0.1], [0.15, -0.1], [0.16, 0.3], [0.24, 0.62], [0, 0.68], [-0.24, 0.62], [-0.16, 0.3]], yarn[1], 0);
  satin(work, [[-0.7, 0.0, 1], [-0.5, -0.52], [0, -0.74], [0.5, -0.52], [0.7, 0.0, 1], [0.3, -0.1], [0, -0.12], [-0.3, -0.1]], yarn[0], 0.15);
  for (const [x, y, r] of [[-0.34, -0.3, 0.09], [0.02, -0.5, 0.1], [0.36, -0.28, 0.09], [0.04, -0.24, 0.06]]) knot(work, x, y, r, yarn[2]);
  chain(work, [[-0.6, 0.68], [0, 0.76], [0.6, 0.68]], green, 0.09);
};
const heart: Picture = (work) => {
  const [a, b, c] = work.yarn;
  satin(work, [[0, -0.28, 1], [0.24, -0.52], [0.56, -0.3], [0.4, 0.14], [0, 0.5, 1], [-0.4, 0.14], [-0.56, -0.3], [-0.24, -0.52]], a, 0.5);
  daisy(work, 0, -0.04, 0.2, 6, b, c, 0.36);
  running(work, ring(0.76), c, 0.09, 0.035);
};
const bee: Picture = (work) => {
  const { yarn, outline } = work;
  const [a, b, c] = yarn;
  for (const s of [-1, 1]) {
    satin(work, [[0, -0.12, 1], [s * 0.3, -0.6], [s * 0.62, -0.5], [s * 0.48, -0.12]], c, s * 0.9);
    chain(work, [[s * 0.06, -0.34], [s * 0.12, -0.56], [s * 0.24, -0.66]], outline, 0.06);
  }
  satin(work, [[0, -0.36], [0.26, -0.1], [0.24, 0.3], [0, 0.58], [-0.24, 0.3], [-0.26, -0.1]], a, Math.PI / 2);
  for (const [y, half] of [[-0.02, 0.24], [0.18, 0.25], [0.37, 0.17]]) stem(work, [[-half, y], [0, y + 0.05], [half, y]], outline, 0.09);
  knot(work, 0, -0.34, 0.12, outline);
  running(work, [[0.2, 0.66], [0.5, 0.5], [0.66, 0.2]], b, 0.08, 0.035);
};
const cherries: Picture = (work) => {
  const { yarn, green } = work;
  stem(work, [[-0.32, 0.2], [-0.18, -0.24], [0.16, -0.64]], green, 0.05);
  stem(work, [[0.36, 0.26], [0.3, -0.2], [0.16, -0.64]], green, 0.05);
  leaf(work, 0.16, -0.6, 0.56, 2.7, green, 0.32);
  for (const [x, y] of [[-0.34, 0.36], [0.36, 0.44]]) {
    satin(work, oval(x, y, 0.27), yarn[0], 0.6);
    spark(work, x - 0.09, y - 0.08, 0.05, yarn[1], 2);
  }
};

const LARGE: readonly Picture[] = [bouquet, bird, moon, mushrooms, moth, hills, berryWreath, fish];
const SMALL: readonly Picture[] = [oneFlower, sprig, oneMushroom, heart, bee, cherries];

// ── Hoop and notions ────────────────────────────────────────────────────────

interface HoopLook {
  wood: Tone;
  metal: Tone;
  gap: string;
  ink: string;
  clothTone: Tone;
}

function drawHoop(work: Work, look: HoopLook, picture: Picture, turn: number) {
  const { ctx, px, cloth, random } = work;
  const { wood, metal, gap, ink, clothTone } = look;
  // Loose cloth around the hoop, gathered in soft waves
  const waves = 13;
  const loose: Knot[] = Array.from({ length: waves * 2 }, (_, i) => {
    const a = (i / (waves * 2)) * TAU;
    const reach = 1.27 + (i % 2 ? 0.075 : -0.02) + (random() - 0.5) * 0.07;
    return [Math.cos(a) * reach, Math.sin(a) * reach];
  });
  ctx.save();
  ctx.globalAlpha = 0.2;
  ctx.rotate(-turn);
  ctx.translate(0.04, 0.08);
  ctx.rotate(turn);
  paint(ctx, ink, () => spline(ctx, loose));
  ctx.restore();
  cut(ctx, clothTone.mid, gap, () => spline(ctx, loose), 0.04);
  clipped(ctx, () => spline(ctx, loose), () => {
    paint(ctx, lerpColor(clothTone.mid, clothTone.deep, 0.5), () => {
      for (let i = 0; i < waves; i++) {
        const a = ((i * 2 + 1.95) / (waves * 2)) * TAU;
        ctx.moveTo(Math.cos(a - 0.02) * 1.0, Math.sin(a - 0.02) * 1.0);
        ctx.quadraticCurveTo(Math.cos(a) * 1.2, Math.sin(a) * 1.2, Math.cos(a + 0.02) * 1.45, Math.sin(a + 0.02) * 1.45);
        ctx.lineTo(Math.cos(a + 0.13) * 1.45, Math.sin(a + 0.13) * 1.45);
        ctx.quadraticCurveTo(Math.cos(a + 0.07) * 1.2, Math.sin(a + 0.07) * 1.2, Math.cos(a + 0.05) * 1.0, Math.sin(a + 0.05) * 1.0);
      }
    });
  });
  if (px > 34) {
    ctx.save();
    ctx.scale(0.965, 0.965);
    ctx.setLineDash([0.05, 0.045]);
    stroke(ctx, clothTone.deep, 0.016, () => spline(ctx, loose));
    ctx.restore();
  }

  disc(ctx, cloth, 0, 0, 1);
  const weave = Math.max(0.03, 3.4 / px);
  if (px > 40) {
    clipped(ctx, () => ctx.arc(0, 0, 1, 0, TAU), () => {
      stroke(ctx, lerpColor(cloth, clothTone.deep, 0.2), Math.max(0.007, 0.6 / px), () => {
        for (let i = -Math.floor(1 / weave); i * weave < 1; i++) {
          ctx.moveTo(i * weave, -1);
          ctx.lineTo(i * weave, 1);
          ctx.moveTo(-1, i * weave);
          ctx.lineTo(1, i * weave);
        }
      });
    });
  }
  ctx.save();
  ctx.scale(0.94, 0.94);
  picture(work);
  ctx.restore();

  // Shadow of the hoop on the cloth, then its two rings
  ctx.save();
  ctx.globalAlpha = 0.22;
  stroke(ctx, ink, 0.07, () => ctx.arc(0, 0, 0.965, Math.PI - turn, Math.PI * 1.75 - turn));
  ctx.restore();
  // Screw between two lugs
  ctx.save();
  ctx.translate(0, -1.17);
  cut(ctx, metal.mid, gap, () => ctx.roundRect(-0.12, -0.1, 0.085, 0.2, 0.02), 0.035);
  cut(ctx, metal.mid, gap, () => ctx.roundRect(0.035, -0.1, 0.085, 0.2, 0.02), 0.035);
  cut(ctx, metal.deep, gap, () => ctx.rect(-0.2, -0.075, 0.3, 0.05), 0.03);
  cut(ctx, metal.light, gap, () => ctx.roundRect(-0.33, -0.115, 0.15, 0.13, 0.03), 0.035);
  if (px > 34) {
    stroke(ctx, metal.deep, 0.014, () => {
      for (let i = 0; i < 4; i++) {
        ctx.moveTo(-0.305 + i * 0.033, -0.1);
        ctx.lineTo(-0.305 + i * 0.033, 0.0);
      }
    });
  }
  ctx.restore();
  stroke(ctx, gap, 0.19, () => ctx.arc(0, 0, 1.055, 0, TAU));
  stroke(ctx, wood.mid, 0.15, () => ctx.arc(0, 0, 1.055, 0, TAU));
  stroke(ctx, wood.deep, Math.max(0.014, 0.8 / px), () => ctx.arc(0, 0, 1.0, 0, TAU));
  stroke(ctx, wood.deep, 0.03, () => ctx.arc(0, 0, 1.115, -turn - 0.4, 1.9 - turn));
  stroke(ctx, wood.light, 0.032, () => ctx.arc(0, 0, 1.075, Math.PI - turn - 0.25, Math.PI * 1.62 - turn));
  if (px > 40) {
    stroke(ctx, wood.deep, 0.01, () => {
      for (let i = 0; i < 9; i++) {
        const a = i * 0.71 + 0.2;
        ctx.moveTo(Math.cos(a) * (1.03 + (i % 3) * 0.02), Math.sin(a) * (1.03 + (i % 3) * 0.02));
        ctx.arc(0, 0, 1.03 + (i % 3) * 0.02, a, a + 0.3);
      }
    });
  }
}

/** Skein of floss with two paper bands, 2 long. */
function drawSkein(ctx: Ctx, px: number, tone: Tone, band: string, gap: string, ink: string) {
  const loops = () => {
    ctx.moveTo(-0.82, -0.2);
    ctx.bezierCurveTo(-1.08, -0.26, -1.08, 0.26, -0.82, 0.2);
    ctx.quadraticCurveTo(-0.55, 0.12, -0.42, 0.13);
    ctx.quadraticCurveTo(0, 0.34, 0.42, 0.13);
    ctx.quadraticCurveTo(0.55, 0.12, 0.82, 0.2);
    ctx.bezierCurveTo(1.08, 0.26, 1.08, -0.26, 0.82, -0.2);
    ctx.quadraticCurveTo(0.55, -0.12, 0.42, -0.13);
    ctx.quadraticCurveTo(0, -0.34, -0.42, -0.13);
    ctx.quadraticCurveTo(-0.55, -0.12, -0.82, -0.2);
    ctx.closePath();
  };
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.translate(0.04, 0.09);
  paint(ctx, ink, loops);
  ctx.restore();
  stroke(ctx, gap, 0.08, () => {
    ctx.moveTo(0.95, 0.05);
    ctx.bezierCurveTo(1.25, 0.2, 1.05, 0.44, 0.8, 0.4);
  });
  stroke(ctx, tone.mid, 0.04, () => {
    ctx.moveTo(0.95, 0.05);
    ctx.bezierCurveTo(1.25, 0.2, 1.05, 0.44, 0.8, 0.4);
  });
  cut(ctx, tone.mid, gap, loops, 0.06);
  if (px > 14) {
    const strands = px > 34 ? 5 : 3;
    clipped(ctx, loops, () => {
      for (const [color, shift] of [[tone.deep, 0], [tone.light, 0.028]] as const) {
        stroke(ctx, color, Math.max(0.018, 0.8 / px), () => {
          for (let i = 0; i < strands; i++) {
            const y = ((i + 0.5) / strands - 0.5) * 0.36 + shift;
            ctx.moveTo(-0.92, y * 1.05);
            ctx.quadraticCurveTo(-0.6, y * 0.7, -0.42, y * 0.6);
            ctx.quadraticCurveTo(0, y * 1.6, 0.42, y * 0.6);
            ctx.quadraticCurveTo(0.6, y * 0.7, 0.92, y * 1.05);
          }
        });
      }
    });
  }
  for (const [x, w] of [[-0.52, 0.17], [0.38, 0.13]]) {
    cut(ctx, band, gap, () => ctx.rect(x, -0.165, w, 0.33), 0.035);
    paint(ctx, tone.deep, () => ctx.rect(x + w * 0.2, -0.05, w * 0.6, 0.1));
  }
}

/** Small open scissors, 2 long, tips to the right. */
function drawScissors(ctx: Ctx, metal: Tone, handle: Tone, gap: string, ink: string) {
  const half = (s: number) => {
    ctx.save();
    ctx.rotate(s * 0.17);
    cut(ctx, metal.mid, gap, () => spline(ctx, [[-0.08, -0.07, 1], [0.35, -0.085], [1.02, 0.0, 1], [0.35, 0.05], [-0.08, 0.05, 1]]), 0.04);
    stroke(ctx, metal.light, 0.02, () => {
      ctx.moveTo(0.05, -0.035);
      ctx.lineTo(0.8, -0.015);
    });
    const bow = () => {
      ctx.moveTo(-0.02, 0);
      ctx.quadraticCurveTo(-0.24, s * 0.02, -0.4, s * 0.1);
      ctx.moveTo(-0.36, s * 0.1);
      ctx.ellipse(-0.64, s * 0.16, 0.28, 0.17, s * -0.1, 0, TAU);
    };
    stroke(ctx, gap, 0.15, bow);
    stroke(ctx, handle.mid, 0.1, bow);
    stroke(ctx, handle.light, 0.024, () => ctx.ellipse(-0.64, s * 0.16, 0.28, 0.17, s * -0.1, 3.4, 5.2));
    ctx.restore();
  };
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.translate(0.03, 0.08);
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.rotate(s * 0.17);
    paint(ctx, ink, () => ctx.ellipse(-0.64, s * 0.16, 0.34, 0.22, 0, 0, TAU));
    paint(ctx, ink, () => spline(ctx, [[-0.3, -0.06, 1], [0.35, -0.085], [1.02, 0, 1], [0.35, 0.05], [-0.3, 0.05, 1]]));
    ctx.restore();
  }
  ctx.restore();
  half(1);
  half(-1);
  disc(ctx, handle.deep, 0, 0, 0.055);
  disc(ctx, metal.light, 0, 0, 0.026);
}

/** Needle with a curling thread, 2 long. */
function drawNeedle(ctx: Ctx, px: number, metal: Tone, thread: Tone, gap: string, bend: number) {
  const wide = Math.max(0.055, 1.7 / px);
  const tail = () => {
    ctx.moveTo(-0.84, 0);
    ctx.bezierCurveTo(-1.2, -0.3 - bend * 0.2, -0.9, -0.66, -0.4, -0.5);
    ctx.bezierCurveTo(0.02, -0.36, -0.12, -0.04 - bend * 0.12, -0.34, -0.2);
    ctx.bezierCurveTo(-0.52, -0.4, 0.2, -0.76, 0.72, -0.42);
  };
  paint(ctx, metal.mid, () => {
    ctx.moveTo(-0.98, 0);
    ctx.quadraticCurveTo(-0.96, -wide * 0.8, -0.8, -wide * 0.7);
    ctx.lineTo(0.4, -wide * 0.45);
    ctx.lineTo(1.0, 0);
    ctx.lineTo(0.4, wide * 0.45);
    ctx.lineTo(-0.8, wide * 0.7);
    ctx.quadraticCurveTo(-0.96, wide * 0.8, -0.98, 0);
  });
  paint(ctx, gap, () => ctx.ellipse(-0.84, 0, 0.08, wide * 0.34, 0, 0, TAU));
  stroke(ctx, gap, Math.max(0.09, 2.6 / px), tail);
  stroke(ctx, thread.mid, Math.max(0.05, 1.3 / px), tail);
}

/** Card wound with floss. */
function drawCard(ctx: Ctx, px: number, tone: Tone, card: string, gap: string) {
  cut(ctx, card, gap, () => spline(ctx, [[-0.6, -0.86], [0, -0.8], [0.6, -0.86], [0.72, -0.6], [0.5, -0.42, 1], [0.5, 0.42, 1], [0.72, 0.6], [0.6, 0.86], [0, 0.8], [-0.6, 0.86], [-0.72, 0.6], [-0.5, 0.42, 1], [-0.5, -0.42, 1], [-0.72, -0.6]]), 0.09);
  cut(ctx, tone.mid, gap, () => ctx.roundRect(-0.56, -0.44, 1.12, 0.88, 0.09), 0.05);
  if (px > 11) {
    stroke(ctx, tone.deep, Math.max(0.035, 0.8 / px), () => {
      for (let i = 1; i < 7; i++) {
        ctx.moveTo(-0.52, -0.44 + i * 0.125);
        ctx.lineTo(0.52, -0.47 + i * 0.125);
      }
    });
  }
  disc(ctx, gap, 0, -0.64, 0.075);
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

// scheme-mode: semantic — bg table cloth, hoops in the palette's wood hue, thread from fgColors
export const embroideryHoopSamplers: PatternGenerator = {
  name: 'embroidery-hoop-samplers',
  displayName: 'Embroidery Hoop Samplers',
  description:
    'Round wooden embroidery hoops with stitched pictures: bouquets, birds, moons, mushrooms, moths and fish in satin stitch, chain stitch and French knots, with skeins of floss, needles and scissors around them.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hoopSize = getParam(options, paramDefs, 'hoopSize');
    const stitchDetail = getParam(options, paramDefs, 'stitchDetail');
    const threads = getParam(options, paramDefs, 'threads');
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
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const vivid = pool.filter((color) => chroma(color) > 60);
    const wood = tone(lerpColor(nearestHue(vivid.length ? vivid : pool, 34), night ? bg : pale, 0.24));
    const steel = lerpColor(pool.reduce((best, color) => (chroma(color) < chroma(best) ? color : best)), bg, 0.3);
    const metal: Tone = { mid: steel, light: lerpColor(steel, pale, 0.55), deep: lerpColor(steel, ink, 0.4) };

    // Tea-towel stripes under everything
    const striped = lerpColor(bg, pool[Math.floor(places(0)() * pool.length)], night ? 0.16 : 0.14);
    ctx.fillStyle = striped;
    const pitch = 0.36 * unit;
    for (const [size, along] of [[width, height], [height, width]]) {
      for (let i = -Math.ceil(size / 2 / pitch); i * pitch < size / 2 + pitch; i++) {
        const at = size / 2 + (i + 0.5) * pitch;
        for (const [shift, wide] of [[-0.03, 0.03], [0.012, 0.008]]) {
          if (along === height) ctx.fillRect(at + shift * unit, 0, Math.max(1, wide * unit), height);
          else ctx.fillRect(0, at + shift * unit, width, Math.max(1, wide * unit));
        }
      }
    }

    // Lay out past the canvas too: a hoop's picture depends on its neighbours.
    const margin = 0.7 * unit;
    const [wide, tall] = [width + margin * 2, height + margin * 2];
    const laid = tossLayout(rand, {
      width: wide,
      height: tall,
      granularity: Math.min(wide, tall) / unit,
      gap: 0.004,
      tiers: [
        { radius: 0.262 * hoopSize, jitter: 0.09 },
        { radius: 0.142 * hoopSize, jitter: 0.12 },
        { radius: 0.066, jitter: 0.16, fill: 0.95 },
        ...(unit > 230 ? [{ radius: 0.026, jitter: 0.25, fill: 0.5 }] : []),
      ],
    }).map((item) => {
      const [kind, a, b, c, d, e, roll, order] = Array.from({ length: 8 }, item.rand);
      const notion = item.tier === 1 && kind < 0.12 + 0.42 * threads;
      return { ...item, x: item.x - margin, y: item.y - margin, kind, a, b, c, d, e, roll, order, notion };
    });
    const pictures = new Map(
      [LARGE, SMALL].flatMap((list, tier) => {
        const hoops = laid.filter((item) => item.tier === tier && !item.notion);
        const kinds = spreadKinds(hoops, list.length);
        return hoops.map((item, i) => [item, list[kinds[i]]] as const);
      }),
    );
    const items = laid.filter(({ x, y, r }) => x > -r * 1.2 && x < width + r * 1.2 && y > -r * 1.2 && y < height + r * 1.2);

    for (const item of [...items].reverse()) {
      const { x, y, r, rotation, tier, rand: own, kind, a, b, c, d, e } = item;
      const main = pick(tones, a);
      const others = tones.filter((candidate) => candidate !== main);
      const second = others.length ? pick(others, b) : main;
      ctx.save();
      ctx.translate(x, y);
      const picture = pictures.get(item);
      if (picture) {
        const scale = r / 1.33;
        const turn = (rotation / TAU - 0.5) * 0.7;
        ctx.rotate(turn);
        ctx.scale(scale, scale);
        // Undyed linen, or cloth in a strong or a soft palette colour
        const dyed = pick(tones, c).mid;
        const linen = lerpColor(pale, wood.mid, 0.1);
        const cloth = d < 0.42 ? linen : d < 0.72 ? lerpColor(dyed, pale, 0.72) : contrastRatio(dyed, pale) > 2.4 ? dyed : lerpColor(ink, dyed, 0.4);
        const deep = lerpColor(cloth, ink, contrastRatio(cloth, ink) < 2 ? 0.45 : 0.24);
        const shows = tones.filter((candidate) => contrastRatio(candidate.mid, cloth) >= 1.55);
        const base = shows.length ? shows : [tone(contrastingColor(cloth, [pale, ink, bg], 2.2))];
        const light = contrastRatio(pale, cloth) >= 1.7 ? [{ mid: pale, light: pale, deep: lerpColor(pale, ink, 0.26) }] : [];
        const from = Math.floor(e * base.length);
        const yarn = [...base.slice(from), ...base.slice(0, from), ...light];
        const only = yarn[0];
        while (yarn.length < 4) {
          const shade = lerpColor(only.mid, cloth, 0.18 + yarn.length * 0.1);
          yarn.push({ mid: shade, light: lerpColor(shade, pale, 0.3), deep: lerpColor(shade, ink, 0.3) });
        }
        const leafColor = nearestHue(base.map(({ mid }) => mid), 130);
        const green = base.find(({ mid }) => mid === leafColor) ?? base[0];
        const flowers = yarn.filter((candidate) => candidate !== green);
        const darkest = contrastingColor(cloth, [ink, pale], 3);
        const work: Work = {
          ctx,
          px: scale,
          cloth,
          gauge: Math.max(mix(0.085, 0.026, stitchDetail), 1.8 / scale),
          yarn: flowers.length >= 3 ? flowers : yarn,
          green,
          outline: { mid: darkest, light: lerpColor(darkest, cloth, 0.3), deep: lerpColor(darkest, cloth, 0.24) },
          random: own,
        };
        drawHoop(work, { wood, metal, gap: bg, ink, clothTone: { mid: lerpColor(cloth, deep, 0.25), light: cloth, deep } }, picture, turn);
      } else {
        ctx.rotate(rotation);
        const band = contrastingColor(main.mid, [pale, bg, ink], 1.4);
        if (tier === 1) {
          ctx.scale(r * 0.96, r * 0.96);
          if (kind < 0.13) drawScissors(ctx, metal, second, bg, ink);
          else {
            // Two skeins side by side
            for (const [side, skein] of [[-1, main], [1, second]] as const) {
              ctx.save();
              ctx.translate(side * 0.06, side * 0.3);
              ctx.rotate(side * 0.05);
              drawSkein(ctx, r, skein, contrastingColor(skein.mid, [pale, bg, ink], 1.4), bg, ink);
              ctx.restore();
            }
          }
        } else if (tier === 2) {
          ctx.scale(r, r);
          if (kind < 0.28 + 0.4 * threads) {
            if (c < 0.42) drawNeedle(ctx, r, metal, main, bg, d);
            else drawSkein(ctx, r, main, band, bg, ink);
          } else if (c < 0.6) {
            ctx.scale(0.8, 0.8);
            drawCard(ctx, r * 0.8, main, lerpColor(pale, wood.mid, 0.2), bg);
          } else {
            // Button
            cut(ctx, main.deep, bg, () => ctx.arc(0, 0.04, 0.62, 0, TAU), 0.1);
            disc(ctx, main.mid, 0, 0, 0.62);
            stroke(ctx, main.deep, 0.06, () => ctx.arc(0, 0, 0.44, 0, TAU));
            for (const [hx, hy] of [[-0.14, -0.14], [0.14, -0.14], [0.14, 0.14], [-0.14, 0.14]]) disc(ctx, bg, hx, hy, 0.075);
          }
        } else if (kind < threads * 0.8) {
          ctx.scale(r, r);
          stroke(ctx, main.mid, 0.14, () => {
            ctx.moveTo(-0.9, 0.1);
            ctx.bezierCurveTo(-0.3, -0.8 * d, 0.2, 0.9 * c, 0.9, -0.2);
          });
        }
      }
      ctx.restore();
    }
  },
};
