import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dogSize', label: 'Dog Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tartanMix', label: 'Tartan Mix (one to many)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'leads', label: 'Leads (short to tangled)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
/** A place on a limb or a body and its half width there. */
type Joint = readonly [number, number, number];

/** One dog unit at dog size 1, as a share of the canvas's short side. A whippet stands 1.7 units tall. */
const SCALE = 0.235;
const COL = 2.45;
const ROW = 1.78;
const GAP = 0.05;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Paint {
  bg: string;
  light: string;
  ink: string;
  shade: string;
  brights: string[];
  furs: string[];
}

// ── Drawing helpers ─────────────────────────────────────────────────────────

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace();
  ctx.stroke();
}

/** A shape with a line in the background colour around it. */
function cut(ctx: Ctx, color: string, gap: string, trace: () => void, width = GAP) {
  ctx.beginPath();
  trace();
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

/** Closed curve through the points; a third number of 1 makes a sharp corner. */
function curve(ctx: Ctx, points: readonly (readonly [number, number, number?])[]) {
  const n = points.length;
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((k) => points[(i + k + n) % n]);
    const out: Dot = p1[2] ? [p1[0], p1[1]] : [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const into: Dot = p2[2] ? [p2[0], p2[1]] : [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    ctx.bezierCurveTo(...out, ...into, p2[0], p2[1]);
  }
  ctx.closePath();
}

/** Curly outline: a ring of small bumps. */
function fluff(ctx: Ctx, x: number, y: number, r: number, bumps = 9, ry = r) {
  for (let i = 0; i < bumps; i++) {
    const angle = (i / bumps) * TAU;
    const [bx, by] = [x + Math.cos(angle) * r * 0.72, y + Math.sin(angle) * ry * 0.72];
    ctx.moveTo(bx + r * 0.4, by);
    ctx.arc(bx, by, r * 0.4, 0, TAU);
  }
  ctx.moveTo(x + r * 0.8, y);
  ctx.ellipse(x, y, r * 0.8, ry * 0.8, 0, 0, TAU);
}

interface Tube {
  x: number[];
  y: number[];
  nx: number[];
  ny: number[];
  r: number[];
  /** Length along the middle line up to each sample. */
  s: number[];
}

/** A smooth body through the joints. Its normal points up while it runs to the right. */
function tube(joints: readonly Joint[], per = 7): Tube {
  const result: Tube = { x: [], y: [], nx: [], ny: [], r: [], s: [] };
  const last = joints.length - 1;
  const at = (i: number) => joints[Math.max(0, Math.min(last, i))];
  const spline = (a: number, b: number, c: number, d: number, t: number) =>
    0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
  for (let i = 0; i < last; i++) {
    for (let k = 0; k < per + (i === last - 1 ? 1 : 0); k++) {
      const t = k / per;
      const [x, y, r] = [0, 1, 2].map((axis) => spline(at(i - 1)[axis], at(i)[axis], at(i + 1)[axis], at(i + 2)[axis], t));
      result.x.push(x);
      result.y.push(y);
      result.r.push(r);
    }
  }
  const n = result.x.length;
  for (let i = 0; i < n; i++) {
    const [a, b] = [Math.max(0, i - 1), Math.min(n - 1, i + 1)];
    const [dx, dy] = [result.x[b] - result.x[a], result.y[b] - result.y[a]];
    const length = Math.hypot(dx, dy) || 1;
    result.nx.push(dy / length);
    result.ny.push(-dx / length);
    result.s.push(i === 0 ? 0 : result.s[i - 1] + Math.hypot(result.x[i] - result.x[i - 1], result.y[i] - result.y[i - 1]));
  }
  return result;
}

function traceTube(ctx: Ctx, t: Tube) {
  const n = t.x.length;
  for (let i = 0; i < n; i++) ctx.lineTo(t.x[i] + t.nx[i] * t.r[i], t.y[i] + t.ny[i] * t.r[i]);
  const end = Math.atan2(t.ny[n - 1], t.nx[n - 1]);
  ctx.arc(t.x[n - 1], t.y[n - 1], t.r[n - 1], end, end + Math.PI);
  for (let i = n - 1; i >= 0; i--) ctx.lineTo(t.x[i] - t.nx[i] * t.r[i], t.y[i] - t.ny[i] * t.r[i]);
  const start = Math.atan2(-t.ny[0], -t.nx[0]);
  ctx.arc(t.x[0], t.y[0], t.r[0], start, start + Math.PI);
  ctx.closePath();
}

// ── Tartan ──────────────────────────────────────────────────────────────────

/** A sett is woven from the pivot outwards and back again. Each entry is a colour and a width. */
type Sett = readonly (readonly [string, number])[];

function sett(rand: Rand, fur: string, tartanMix: number, colors: Paint): Sett {
  const [kind, a, b, c] = rolls(rand, 4);
  const usable = colors.brights.filter((color) => contrastRatio(color, fur) >= 1.3);
  const pool = usable.length > 0 ? usable : [contrastingColor(fur, [...colors.brights, colors.light, colors.ink], 1.5)];
  // A low mix keeps the whole pack in the same few cloths.
  const main = pool[Math.floor(a * Math.max(1, Math.round(pool.length * tartanMix)))];
  const rest = withoutColor(colors.brights, main);
  const second = contrastingColor(main, [pick(rest, b * (0.3 + 0.7 * tartanMix)), colors.ink, colors.light], 1.5);
  const third = contrastingColor(main, [pick(withoutColor(rest, second), c), colors.light, colors.ink], 1.4);
  const bright = contrastingColor(main, [colors.light, colors.ink], 1.7);
  const dark = contrastingColor(main, [colors.ink, colors.light], 1.7);
  const kinds: Sett[] = [
    [[main, 9], [second, 5], [main, 2], [second, 1.4], [main, 2], [bright, 0.9]],
    [[second, 6], [main, 1.6], [second, 1.6], [main, 8], [bright, 0.8], [main, 1.6], [third, 1.2]],
    [[main, 5], [dark, 1.3], [main, 1.3], [dark, 5], [second, 5], [bright, 0.8]],
    [[main, 11], [bright, 0.8], [main, 1.3], [second, 3.4], [main, 1.3], [bright, 0.8]],
    [[dark, 5], [main, 5], [third, 0.9], [main, 5], [dark, 1.2], [main, 1.2], [dark, 1.2]],
    [[bright, 5], [main, 3], [bright, 1.2], [second, 2.6], [bright, 1.2], [main, 1.2]],
  ];
  return pick(kinds.slice(0, Math.max(1, Math.round(tartanMix * kinds.length))), kind);
}

/** Bands of the sett between two positions, as [from, to, colour]. */
function bands(cloth: Sett, from: number, to: number, repeat: number): [number, number, string][] {
  const there = [...cloth, ...[...cloth].reverse()];
  const total = there.reduce((sum, [, w]) => sum + w, 0);
  const unit = repeat / total;
  const result: [number, number, string][] = [];
  let at = Math.floor(from / repeat) * repeat;
  for (let i = 0; at < to && i < 400; i++) {
    const [color, w] = there[i % there.length];
    const next = at + w * unit;
    if (next > from) {
      const before = result[result.length - 1];
      if (before && before[2] === color) before[1] = Math.min(to, next);
      else result.push([Math.max(from, at), Math.min(to, next), color]);
    }
    at = next;
  }
  return result;
}

/**
 * Weave the sett over a surface: warp in full colour, weft half over it, so
 * that crossing colours blend as they do in real cloth. `place(u, v)` bends the
 * cloth with the body. The caller has already clipped to the garment.
 */
function weave(ctx: Ctx, cloth: Sett, box: readonly [number, number, number, number], repeat: number, place: (u: number, v: number) => Dot) {
  const [u0, u1, v0, v1] = box;
  const strip = (color: string, spots: (k: number, edge: 0 | 1) => Dot) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    const steps = range(0, 1, 12);
    steps.forEach((k) => ctx.lineTo(...spots(k, 0)));
    steps.reverse().forEach((k) => ctx.lineTo(...spots(k, 1)));
    ctx.closePath();
    ctx.fill();
  };
  const seam = repeat * 0.008;
  for (const [from, to, color] of bands(cloth, u0, u1, repeat)) strip(color, (k, edge) => place(edge ? to + seam : from, mix(v0, v1, k)));
  for (const [from, to, color] of bands(cloth, v0, v1, repeat)) strip(withAlpha(color, 0.52), (k, edge) => place(mix(u0, u1, k), edge ? to : from));
}

// ── The dogs, facing right with the ground at y = 0 ─────────────────────────

interface Head {
  x: number;
  y: number;
  /** Where the cap sits, relative to the head. */
  cap: Dot;
  draw: (ctx: Ctx, dog: Coat) => void;
}

interface Breed {
  /** Middle line from the rump over the back up to the neck. */
  body: readonly Joint[];
  /** Samples of the body that the coat covers, as shares of its length. */
  coat: Dot;
  /** Share of the body's length where the collar sits. */
  collar: number;
  front: readonly Joint[];
  hind: readonly Joint[];
  /** Distance between the near and the far leg. */
  apart: number;
  stride: number;
  tail: (ctx: Ctx, dog: Coat, wag: number) => void;
  head: Head;
  /** Long hair that hangs from the body, drawn over the legs. */
  skirt?: (ctx: Ctx, dog: Coat) => void;
  fur: 'dark' | 'pale' | 'brown' | 'grey' | 'any';
  /** Overall size against the others. */
  size: number;
  width: number;
}

interface Coat {
  fur: string;
  /** Muzzle, feet, chest and patches. */
  mark: string;
  far: string;
  line: string;
  nose: string;
  gap: string;
  tongue: string;
  mood: number;
}

function eye(ctx: Ctx, dog: Coat, x: number, y: number, on: string, r = 0.036) {
  const color = contrastingColor(on, [dog.line, dog.gap, dog.fur], 2.2);
  if (dog.mood < 0.2) {
    stroke(ctx, color, r * 0.8, () => ctx.arc(x, y - r * 0.4, r * 1.3, 0.12 * Math.PI, 0.88 * Math.PI));
    return;
  }
  disc(ctx, color, x, y, r, r * 1.1);
  disc(ctx, on, x + r * 0.3, y - r * 0.35, r * 0.28);
}

function nose(ctx: Ctx, dog: Coat, x: number, y: number, on: string, r = 0.055) {
  const color = contrastingColor(on, [dog.nose, dog.line], 1.8);
  // On a black dog a full light nose would look like a bite out of the muzzle.
  disc(ctx, contrastRatio(color, dog.gap) < 1.3 ? lerpColor(on, color, 0.5) : color, x, y, r, r * 0.82, 0.2);
}

const mouth = (ctx: Ctx, dog: Coat, on: string, trace: () => void) => stroke(ctx, contrastingColor(on, [dog.line, dog.gap], 1.9), 0.026, trace);

function tongue(ctx: Ctx, dog: Coat, x: number, y: number) {
  if (dog.mood < 0.55) return;
  cut(ctx, dog.tongue, dog.gap, () => {
    ctx.moveTo(x - 0.045, y);
    ctx.lineTo(x - 0.04, y + 0.12);
    ctx.arc(x, y + 0.12, 0.042, Math.PI, 0, true);
    ctx.lineTo(x + 0.045, y);
    ctx.closePath();
  }, 0.03);
}

const zigzag = (ctx: Ctx, from: Dot, to: Dot, teeth: number, depth: number) => {
  for (let i = 0; i < teeth; i++) {
    const [a, b] = [(i + 0.5) / teeth, (i + 1) / teeth];
    ctx.lineTo(mix(from[0], to[0], a), mix(from[1], to[1], a) + depth * (i % 2 ? 0.7 : 1));
    ctx.lineTo(mix(from[0], to[0], b), mix(from[1], to[1], b));
  }
};

const SCOTTIE: Breed = {
  body: [[-0.72, -0.62, 0.24], [-0.45, -0.62, 0.27], [-0.05, -0.6, 0.29], [0.3, -0.63, 0.29], [0.48, -0.8, 0.22], [0.56, -0.98, 0.18]],
  coat: [0.04, 0.8],
  collar: 0.84,
  front: [[0.32, -0.5, 0.14], [0.34, -0.25, 0.11], [0.36, -0.07, 0.1]],
  hind: [[-0.66, -0.52, 0.17], [-0.62, -0.28, 0.12], [-0.64, -0.07, 0.1]],
  apart: 0.14,
  stride: 0.3,
  tail: (ctx, dog, wag) =>
    cut(ctx, dog.fur, dog.gap, () => {
      ctx.moveTo(-0.98, -0.72);
      ctx.quadraticCurveTo(-1.0, -1.0, -0.94 + wag * 0.12, -1.24);
      ctx.quadraticCurveTo(-0.8, -1.0, -0.72, -0.78);
      ctx.closePath();
    }),
  skirt: (ctx, dog) =>
    cut(ctx, dog.fur, dog.gap, () => {
      ctx.moveTo(-0.66, -0.52);
      ctx.lineTo(0.5, -0.56);
      ctx.lineTo(0.52, -0.34);
      zigzag(ctx, [0.52, -0.34], [-0.62, -0.3], 11, 0.13);
      ctx.closePath();
    }, 0.001),
  head: {
    x: 0.68,
    y: -1.12,
    cap: [-0.1, -0.2],
    draw: (ctx, dog) => {
      const { fur, gap } = dog;
      for (const [x, lean] of [[0.02, 0.03], [-0.14, -0.05]]) {
        cut(ctx, x > 0 ? dog.far : fur, gap, () => {
          ctx.moveTo(x - 0.1, -0.14);
          ctx.lineTo(x - 0.02 + lean, -0.44);
          ctx.lineTo(x + 0.09, -0.14);
          ctx.closePath();
        });
      }
      cut(ctx, fur, gap, () => {
        ctx.moveTo(-0.25, 0.06);
        ctx.quadraticCurveTo(-0.26, -0.2, -0.06, -0.21);
        ctx.quadraticCurveTo(0.12, -0.22, 0.24, -0.13);
        ctx.quadraticCurveTo(0.42, -0.12, 0.5, -0.08);
        ctx.quadraticCurveTo(0.56, 0.0, 0.52, 0.08);
        ctx.lineTo(0.5, 0.3);
        zigzag(ctx, [0.5, 0.3], [0.12, 0.22], 4, 0.12);
        ctx.quadraticCurveTo(-0.2, 0.26, -0.25, 0.06);
        ctx.closePath();
      });
      const brow = contrastingColor(fur, [dog.mark, dog.gap], 1.4);
      cut(ctx, brow, brow, () => {
        ctx.moveTo(0.08, -0.17);
        ctx.quadraticCurveTo(0.2, -0.17, 0.3, -0.02);
        ctx.quadraticCurveTo(0.14, -0.03, 0.08, -0.17);
      }, 0.01);
      eye(ctx, dog, 0.12, -0.05, fur, 0.033);
      nose(ctx, dog, 0.52, -0.05, fur, 0.06);
      mouth(ctx, dog, fur, () => {
        ctx.moveTo(0.48, 0.09);
        ctx.quadraticCurveTo(0.36, 0.14, 0.24, 0.07);
      });
    },
  },
  fur: 'dark',
  size: 0.98,
  width: 1.05,
};

const WESTIE: Breed = {
  ...SCOTTIE,
  body: [[-0.6, -0.62, 0.23], [-0.35, -0.62, 0.26], [0, -0.6, 0.27], [0.3, -0.64, 0.27], [0.44, -0.82, 0.21], [0.5, -0.98, 0.18]],
  tail: (ctx, dog, wag) =>
    cut(ctx, dog.fur, dog.gap, () => {
      ctx.moveTo(-0.84, -0.72);
      ctx.quadraticCurveTo(-0.92, -0.98, -0.78 + wag * 0.14, -1.18);
      ctx.quadraticCurveTo(-0.64, -0.98, -0.6, -0.76);
      ctx.closePath();
    }),
  head: {
    x: 0.6,
    y: -1.14,
    cap: [-0.06, -0.26],
    draw: (ctx, dog) => {
      const { fur, gap } = dog;
      for (const x of [0.14, -0.16]) {
        cut(ctx, fur, gap, () => {
          ctx.moveTo(x - 0.09, -0.18);
          ctx.lineTo(x + (x > 0 ? 0.05 : -0.03), -0.44);
          ctx.lineTo(x + 0.09, -0.18);
          ctx.closePath();
        });
        disc(ctx, dog.tongue, x + 0.005, -0.27, 0.028, 0.06);
      }
      // A round head of tufts
      cut(ctx, fur, gap, () => {
        for (let i = 0; i <= 30; i++) {
          const angle = (i / 30) * TAU;
          const r = (i % 2 ? 0.27 : 0.335) * (Math.sin(angle) > 0.3 ? 1.06 : 1);
          ctx.lineTo(0.02 + Math.cos(angle) * r, 0.01 + Math.sin(angle) * r);
        }
        ctx.closePath();
      });
      const shade = lerpColor(fur, dog.line, 0.16);
      disc(ctx, shade, 0.17, 0.09, 0.15, 0.115);
      disc(ctx, fur, 0.17, 0.07, 0.15, 0.11);
      eye(ctx, dog, 0.03, -0.05, fur, 0.04);
      eye(ctx, dog, 0.23, -0.06, fur, 0.036);
      nose(ctx, dog, 0.18, 0.04, fur, 0.052);
      tongue(ctx, dog, 0.165, 0.13);
      mouth(ctx, dog, fur, () => {
        ctx.moveTo(0.06, 0.12);
        ctx.quadraticCurveTo(0.13, 0.17, 0.175, 0.09);
        ctx.quadraticCurveTo(0.22, 0.17, 0.28, 0.11);
      });
    },
  },
  fur: 'pale',
  size: 0.92,
  width: 0.95,
};

const FOX_TERRIER: Breed = {
  body: [[-0.55, -0.92, 0.18], [-0.3, -0.93, 0.21], [0, -0.9, 0.24], [0.28, -0.9, 0.25], [0.42, -1.08, 0.18], [0.5, -1.3, 0.13]],
  coat: [0.03, 0.78],
  collar: 0.86,
  front: [[0.3, -0.78, 0.13], [0.32, -0.42, 0.075], [0.33, -0.2, 0.068], [0.38, -0.05, 0.06]],
  hind: [[-0.52, -0.84, 0.17], [-0.4, -0.52, 0.11], [-0.6, -0.27, 0.06], [-0.52, -0.05, 0.06]],
  apart: 0.12,
  stride: 0.42,
  tail: (ctx, dog, wag) => cut(ctx, dog.mark, dog.gap, () => traceTube(ctx, tube([[-0.62, -0.98, 0.075], [-0.72, -1.14, 0.06], [-0.74 + wag * 0.14, -1.34, 0.045]]))),
  head: {
    x: 0.58,
    y: -1.46,
    cap: [-0.05, -0.17],
    draw: (ctx, dog) => {
      const { fur, mark, gap } = dog;
      cut(ctx, fur, gap, () =>
        curve(ctx, [[-0.2, 0.02], [-0.14, -0.15], [0.02, -0.18], [0.2, -0.13], [0.44, -0.11, 1], [0.53, -0.06], [0.54, 0.04], [0.5, 0.2, 1], [0.38, 0.15], [0.18, 0.13], [-0.04, 0.17]]),
      );
      ctx.save();
      ctx.beginPath();
      ctx.rect(-0.3, -0.3, 0.47, 0.6);
      ctx.clip();
      ctx.beginPath();
      curve(ctx, [[-0.2, 0.02], [-0.14, -0.15], [0.02, -0.18], [0.2, -0.13], [0.24, -0.02], [0.14, 0.06], [0.0, 0.17]]);
      ctx.fillStyle = mark;
      ctx.fill();
      ctx.restore();
      eye(ctx, dog, 0.13, -0.055, mark, 0.032);
      nose(ctx, dog, 0.53, -0.055, fur, 0.055);
      mouth(ctx, dog, fur, () => {
        ctx.moveTo(0.5, 0.06);
        ctx.quadraticCurveTo(0.38, 0.1, 0.27, 0.05);
      });
      // Ear folded forward
      cut(ctx, lerpColor(mark, dog.line, 0.25), gap, () => {
        ctx.moveTo(-0.15, -0.16);
        ctx.quadraticCurveTo(-0.06, -0.25, 0.05, -0.19);
        ctx.quadraticCurveTo(0.09, -0.1, 0.075, 0.02);
        ctx.quadraticCurveTo(-0.04, -0.02, -0.15, -0.16);
      });
    },
  },
  fur: 'pale',
  size: 0.94,
  width: 0.95,
};

const YORKIE: Breed = {
  body: [[-0.5, -0.56, 0.2], [-0.25, -0.58, 0.23], [0.05, -0.56, 0.24], [0.28, -0.62, 0.23], [0.4, -0.78, 0.18], [0.46, -0.92, 0.15]],
  coat: [0.03, 0.78],
  collar: 0.8,
  front: [[0.24, -0.4, 0.1], [0.27, -0.2, 0.08], [0.3, -0.055, 0.075]],
  hind: [[-0.46, -0.4, 0.12], [-0.44, -0.2, 0.09], [-0.42, -0.055, 0.075]],
  apart: 0.13,
  stride: 0.24,
  tail: (ctx, dog, wag) =>
    cut(ctx, dog.fur, dog.gap, () => curve(ctx, [[-0.6, -0.66], [-0.78, -0.92 - wag * 0.1], [-1.02, -0.86], [-1.12, -0.56, 1], [-0.98, -0.64, 1], [-0.92, -0.48, 1], [-0.8, -0.6]])),
  skirt: (ctx, dog) => {
    cut(ctx, dog.fur, dog.gap, () => {
      ctx.moveTo(-0.68, -0.6);
      ctx.quadraticCurveTo(-0.1, -0.7, 0.5, -0.66);
      ctx.quadraticCurveTo(0.56, -0.4, 0.5, -0.12);
      zigzag(ctx, [0.5, -0.12], [-0.72, -0.1], 9, 0.07);
      ctx.quadraticCurveTo(-0.76, -0.4, -0.68, -0.6);
    }, 0.02);
    stroke(ctx, lerpColor(dog.fur, dog.line, 0.3), 0.018, () => {
      for (let i = 0; i < 9; i++) {
        const x = -0.6 + i * 0.13;
        ctx.moveTo(x, -0.42 + (i % 3) * 0.05);
        ctx.quadraticCurveTo(x + 0.03, -0.26, x - 0.02, -0.12);
      }
    });
  },
  head: {
    x: 0.54,
    y: -1.06,
    cap: [-0.04, -0.24],
    draw: (ctx, dog) => {
      const { mark, gap } = dog;
      for (const x of [0.15, -0.13]) {
        cut(ctx, mark, gap, () => {
          ctx.moveTo(x - 0.08, -0.14);
          ctx.lineTo(x + (x > 0 ? 0.07 : -0.06), -0.38);
          ctx.lineTo(x + 0.08, -0.12);
          ctx.closePath();
        });
      }
      // Long hair parted over the face
      cut(ctx, mark, gap, () => {
        ctx.moveTo(-0.02, -0.25);
        ctx.bezierCurveTo(-0.32, -0.24, -0.32, 0.1, -0.33, 0.42);
        zigzag(ctx, [-0.33, 0.42], [-0.06, 0.4], 3, 0.09);
        ctx.quadraticCurveTo(0.02, 0.3, 0.06, 0.24);
        ctx.lineTo(0.12, 0.46);
        zigzag(ctx, [0.12, 0.46], [0.38, 0.4], 3, 0.08);
        ctx.bezierCurveTo(0.42, 0.1, 0.34, -0.26, -0.02, -0.25);
        ctx.closePath();
      });
      const light = lerpColor(mark, gap, 0.35);
      disc(ctx, light, 0.19, 0.08, 0.16, 0.12);
      stroke(ctx, lerpColor(mark, dog.line, 0.3), 0.017, () => {
        for (const [x, y, dx] of [[-0.2, -0.02, -0.05], [-0.12, 0.08, -0.04], [0.3, 0.2, 0.03]]) {
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(x + dx, y + 0.12, x + dx, y + 0.24);
        }
      });
      eye(ctx, dog, 0.06, -0.03, mark, 0.036);
      eye(ctx, dog, 0.24, -0.04, mark, 0.034);
      nose(ctx, dog, 0.19, 0.05, light, 0.046);
      tongue(ctx, dog, 0.18, 0.13);
      // Topknot with a bow
      cut(ctx, mark, gap, () => curve(ctx, [[-0.04, -0.24, 1], [-0.1, -0.42], [0.02, -0.52], [0.13, -0.4], [0.06, -0.24, 1]]), 0.035);
      for (const s of [-1, 1]) {
        cut(ctx, dog.tongue, gap, () => {
          ctx.moveTo(0.01, -0.27);
          ctx.lineTo(0.01 + s * 0.13, -0.35);
          ctx.lineTo(0.01 + s * 0.13, -0.2);
          ctx.closePath();
        }, 0.025);
      }
    },
  },
  fur: 'grey',
  size: 0.92,
  width: 0.95,
};

const DACHSHUND: Breed = {
  body: [[-1.0, -0.52, 0.2], [-0.72, -0.52, 0.225], [-0.2, -0.5, 0.215], [0.3, -0.52, 0.24], [0.56, -0.62, 0.22], [0.72, -0.8, 0.16], [0.8, -0.95, 0.14]],
  coat: [0.07, 0.79],
  collar: 0.87,
  front: [[0.46, -0.4, 0.13], [0.45, -0.2, 0.09], [0.52, -0.06, 0.08]],
  hind: [[-0.94, -0.42, 0.17], [-0.84, -0.22, 0.1], [-0.86, -0.06, 0.08]],
  apart: 0.17,
  stride: 0.34,
  tail: (ctx, dog, wag) => cut(ctx, dog.fur, dog.gap, () => traceTube(ctx, tube([[-1.1, -0.56, 0.09], [-1.32, -0.6, 0.06], [-1.5, -0.74 - wag * 0.12, 0.022]]))),
  head: {
    x: 0.88,
    y: -1.06,
    cap: [-0.04, -0.17],
    draw: (ctx, dog) => {
      const { fur, mark, gap } = dog;
      const outline = () => curve(ctx, [[-0.2, 0.06], [-0.17, -0.12], [0.0, -0.2], [0.16, -0.13], [0.36, -0.05], [0.53, -0.01], [0.55, 0.09], [0.36, 0.13], [0.16, 0.15], [-0.04, 0.2]]);
      cut(ctx, fur, gap, outline);
      ctx.save();
      ctx.beginPath();
      outline();
      ctx.clip();
      ctx.fillStyle = mark;
      ctx.beginPath();
      ctx.moveTo(0.1, 0.3);
      ctx.bezierCurveTo(0.12, 0.08, 0.3, 0.03, 0.7, 0.05);
      ctx.lineTo(0.7, 0.3);
      ctx.fill();
      disc(ctx, mark, 0.13, -0.12, 0.034, 0.024, 0.4);
      ctx.restore();
      eye(ctx, dog, 0.12, -0.055, fur, 0.033);
      nose(ctx, dog, 0.555, 0.025, mark, 0.05);
      mouth(ctx, dog, mark, () => {
        ctx.moveTo(0.52, 0.085);
        ctx.quadraticCurveTo(0.36, 0.12, 0.25, 0.07);
      });
      cut(ctx, lerpColor(fur, dog.line, 0.22), gap, () => curve(ctx, [[-0.02, -0.14, 1], [-0.16, -0.13], [-0.23, 0.06], [-0.18, 0.26], [-0.06, 0.28], [0.02, 0.1]]));
    },
  },
  fur: 'brown',
  size: 1,
  width: 1.2,
};

const WHIPPET: Breed = {
  body: [[-0.6, -1.0, 0.16], [-0.38, -1.1, 0.165], [-0.1, -1.08, 0.18], [0.2, -0.98, 0.27], [0.36, -1.06, 0.23], [0.52, -1.3, 0.125], [0.62, -1.54, 0.1]],
  coat: [0.03, 0.75],
  collar: 0.86,
  front: [[0.26, -0.84, 0.13], [0.24, -0.5, 0.066], [0.27, -0.24, 0.05], [0.33, -0.045, 0.05]],
  hind: [[-0.56, -0.94, 0.17], [-0.38, -0.6, 0.105], [-0.66, -0.32, 0.05], [-0.56, -0.045, 0.05]],
  apart: 0.12,
  stride: 0.44,
  tail: (ctx, dog, wag) => cut(ctx, dog.fur, dog.gap, () => traceTube(ctx, tube([[-0.7, -0.98, 0.07], [-0.86, -0.74, 0.045], [-0.98, -0.46, 0.035], [-1.18 - wag * 0.08, -0.42 - wag * 0.12, 0.018]]))),
  head: {
    x: 0.68,
    y: -1.66,
    cap: [-0.05, -0.13],
    draw: (ctx, dog) => {
      const { fur, mark, gap } = dog;
      cut(ctx, fur, gap, () => curve(ctx, [[-0.19, 0.04], [-0.14, -0.1], [0.02, -0.14], [0.17, -0.08], [0.38, 0.0], [0.5, 0.05], [0.49, 0.12], [0.3, 0.13], [0.1, 0.12], [-0.06, 0.15]]));
      ctx.save();
      ctx.beginPath();
      curve(ctx, [[-0.19, 0.04], [-0.14, -0.1], [0.02, -0.14], [0.17, -0.08], [0.38, 0.0], [0.5, 0.05], [0.49, 0.12], [0.3, 0.13], [0.1, 0.12], [-0.06, 0.15]]);
      ctx.clip();
      disc(ctx, mark, 0.44, 0.1, 0.2, 0.07);
      ctx.restore();
      eye(ctx, dog, 0.1, -0.03, fur, 0.032);
      nose(ctx, dog, 0.5, 0.065, mark, 0.042);
      cut(ctx, lerpColor(fur, dog.line, 0.25), gap, () => curve(ctx, [[0.0, -0.13, 1], [-0.12, -0.17], [-0.3, -0.06, 1], [-0.17, 0.0], [-0.05, -0.04]]), 0.04);
    },
  },
  fur: 'any',
  size: 0.98,
  width: 0.98,
};

const POODLE: Breed = {
  body: [[-0.52, -0.98, 0.15], [-0.3, -0.98, 0.17], [0, -0.95, 0.21], [0.24, -0.95, 0.24], [0.36, -1.12, 0.17], [0.44, -1.34, 0.12]],
  coat: [0.03, 0.77],
  collar: 0.84,
  front: [[0.26, -0.82, 0.11], [0.27, -0.46, 0.055], [0.28, -0.2, 0.05], [0.33, -0.045, 0.055]],
  hind: [[-0.48, -0.9, 0.15], [-0.38, -0.58, 0.08], [-0.55, -0.28, 0.05], [-0.48, -0.045, 0.055]],
  apart: 0.12,
  stride: 0.4,
  tail: (ctx, dog, wag) => {
    const [x, y] = [-0.78 + wag * 0.12, -1.42];
    cut(ctx, dog.fur, dog.gap, () => traceTube(ctx, tube([[-0.6, -1.02, 0.045], [-0.7, -1.2, 0.035], [x, y, 0.035]])));
    cut(ctx, dog.fur, dog.gap, () => fluff(ctx, x, y, 0.15));
  },
  head: {
    x: 0.52,
    y: -1.52,
    cap: [-0.05, -0.36],
    draw: (ctx, dog) => {
      const { fur, gap } = dog;
      cut(ctx, fur, gap, () => curve(ctx, [[-0.12, 0.1], [-0.14, -0.08], [0.04, -0.14], [0.2, -0.07], [0.4, -0.02], [0.48, 0.05], [0.42, 0.12], [0.22, 0.11], [0.06, 0.15]]));
      eye(ctx, dog, 0.13, -0.025, fur, 0.032);
      nose(ctx, dog, 0.47, 0.015, fur, 0.046);
      mouth(ctx, dog, fur, () => {
        ctx.moveTo(0.42, 0.075);
        ctx.quadraticCurveTo(0.3, 0.1, 0.22, 0.05);
      });
      cut(ctx, fur, gap, () => fluff(ctx, -0.04, -0.2, 0.22, 10));
      cut(ctx, lerpColor(fur, dog.line, 0.16), gap, () => {
        fluff(ctx, -0.14, 0.12, 0.13, 8, 0.2);
      });
    },
  },
  fur: 'any',
  size: 0.98,
  width: 0.92,
};

const CORGI: Breed = {
  body: [[-0.74, -0.58, 0.23], [-0.45, -0.58, 0.245], [0, -0.56, 0.25], [0.34, -0.6, 0.27], [0.5, -0.78, 0.22], [0.58, -0.96, 0.19]],
  coat: [0.04, 0.78],
  collar: 0.82,
  front: [[0.34, -0.42, 0.13], [0.35, -0.2, 0.085], [0.41, -0.055, 0.075]],
  hind: [[-0.7, -0.46, 0.19], [-0.62, -0.22, 0.1], [-0.62, -0.055, 0.075]],
  apart: 0.15,
  stride: 0.34,
  tail: (ctx, dog) => {
    cut(ctx, dog.mark, dog.gap, () => fluff(ctx, -0.95, -0.64, 0.12, 8));
  },
  head: {
    x: 0.68,
    y: -1.1,
    cap: [-0.02, -0.18],
    draw: (ctx, dog) => {
      const { fur, mark, gap } = dog;
      for (const x of [0.13, -0.15]) {
        cut(ctx, x > 0 ? dog.far : fur, gap, () => curve(ctx, [[x - 0.1, -0.12, 1], [x - 0.09, -0.32], [x + (x > 0 ? 0.04 : -0.02), -0.48], [x + 0.09, -0.32], [x + 0.1, -0.1, 1]]));
        disc(ctx, dog.tongue, x, -0.28, 0.035, 0.1);
      }
      const outline = () => curve(ctx, [[-0.25, 0.06], [-0.2, -0.12], [-0.02, -0.2], [0.16, -0.14], [0.34, -0.02], [0.46, 0.02], [0.46, 0.1], [0.3, 0.16], [0.08, 0.2], [-0.14, 0.2]]);
      cut(ctx, fur, gap, outline);
      ctx.save();
      ctx.beginPath();
      outline();
      ctx.clip();
      ctx.fillStyle = mark;
      ctx.beginPath();
      ctx.moveTo(0.02, 0.3);
      ctx.bezierCurveTo(-0.04, 0.08, 0.14, 0.04, 0.16, -0.02);
      ctx.bezierCurveTo(0.18, -0.12, 0.12, -0.16, 0.12, -0.3);
      ctx.lineTo(0.22, -0.2);
      ctx.bezierCurveTo(0.24, -0.06, 0.4, -0.02, 0.6, 0.0);
      ctx.lineTo(0.6, 0.3);
      ctx.fill();
      ctx.restore();
      eye(ctx, dog, 0.08, -0.035, fur, 0.036);
      nose(ctx, dog, 0.47, 0.035, mark, 0.05);
      tongue(ctx, dog, 0.34, 0.14);
      mouth(ctx, dog, mark, () => {
        ctx.moveTo(0.43, 0.09);
        ctx.quadraticCurveTo(0.32, 0.15, 0.2, 0.08);
      });
    },
  },
  fur: 'brown',
  size: 0.96,
  width: 1.0,
};

const BREEDS: readonly Breed[] = [SCOTTIE, DACHSHUND, WHIPPET, POODLE, FOX_TERRIER, WESTIE, YORKIE, CORGI];

// ── Putting a dog together ──────────────────────────────────────────────────

function drawLeg(ctx: Ctx, joints: readonly Joint[], swing: number, shift: number, color: string, paw: string, gap: string) {
  const [hx, hy] = joints[0];
  const [cos, sin] = [Math.cos(swing), Math.sin(swing)];
  // The leg swings at the hip, and the knee gives when it moves back.
  const spots = joints.map(([x, y, r], i): Joint => {
    const [dx, dy] = [x - hx, y - hy];
    const give = swing > 0 && i > 1 ? 0.06 : 0;
    return [hx + shift + dx * cos - dy * sin - give, hy + dx * sin + dy * cos - give * 0.7, r];
  });
  const [px, py, pr] = spots[spots.length - 1];
  const body = tube(spots, 6);
  cut(ctx, color, gap, () => {
    traceTube(ctx, body);
    ctx.moveTo(px + pr * 1.9, py);
    ctx.ellipse(px + pr * 0.55, py + pr * 0.1, pr * 1.45, pr * 0.95, 0, 0, TAU);
  });
  if (paw !== color) disc(ctx, paw, px + pr * 0.55, py + pr * 0.1, pr * 1.45, pr * 0.95);
}

function drawCap(ctx: Ctx, cloth: Sett, [x, y]: Dot, colors: Paint) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.2);
  const top = () => curve(ctx, [[-0.23, 0.02], [-0.25, -0.1], [-0.06, -0.19], [0.2, -0.13], [0.27, -0.02], [0.2, 0.06], [0, 0.07]]);
  cut(ctx, cloth[0][0], colors.bg, top);
  ctx.save();
  ctx.beginPath();
  top();
  ctx.clip();
  weave(ctx, cloth, [-0.32, 0.32, -1.3, 1.3], 0.34, (u, v) => [u * (1 - 0.12 * v * v), -0.06 + Math.sin(v) * 0.15 + u * u * 0.4]);
  ctx.restore();
  cut(ctx, contrastingColor(cloth[0][0], [cloth[1][0], colors.ink, colors.light], 1.4), colors.bg, () => ctx.roundRect(-0.17, 0.02, 0.34, 0.07, 0.03), 0.03);
  cut(ctx, contrastingColor(colors.bg, [contrastingColor(cloth[0][0], [colors.light, colors.ink], 1.4), cloth[1][0], colors.ink, colors.light], 1.35), colors.bg, () => fluff(ctx, -0.02, -0.21, 0.075, 7), 0.03);
  ctx.restore();
}

function drawDog(ctx: Ctx, breed: Breed, rand: Rand, tartanMix: number, colors: Paint, detail: boolean): void {
  const [furRoll, markRoll, gait, wag, mood, wear, trimRoll] = rolls(rand, 7);
  const { bg, light, ink } = colors;
  const wanted = {
    dark: [ink, colors.furs[0]],
    pale: [lerpColor(light, colors.furs[1], 0.16), lerpColor(light, ink, 0.2)],
    brown: [colors.furs[0], colors.furs[1], lerpColor(colors.furs[0], ink, 0.45)],
    grey: [lerpColor(ink, light, 0.35), lerpColor(ink, colors.furs[0], 0.3)],
    any: [colors.furs[0], lerpColor(light, ink, 0.45), colors.furs[1], ink, lerpColor(light, colors.furs[1], 0.3)],
  }[breed.fur];
  const fur = contrastingColor(bg, [pick(wanted, furRoll), ...wanted, ink, light], 1.22);
  const mark = breed.fur === 'pale' ? contrastingColor(fur, [pick([colors.furs[0], ink], markRoll), ink], 1.5) : contrastingColor(fur, [lerpColor(fur, light, 0.78), lerpColor(fur, ink, 0.5)], 1.35);
  const line = contrastingColor(fur, [ink, light], 2.4);
  const cloth = sett(forkRand(rand), fur, tartanMix, colors);
  const main = cloth[0][0];
  const reds = nearestHue(colors.brights, 4);
  const dog: Coat = {
    fur,
    mark,
    far: lerpColor(fur, contrastingColor(fur, [ink, light], 1.6), 0.24),
    line,
    nose: ink,
    gap: bg,
    tongue: contrastingColor(fur, [lerpColor(reds, light, 0.25), reds, light, ink], 1.3),
    mood,
  };
  const socks = breed === FOX_TERRIER ? fur : breed === CORGI || breed === DACHSHUND ? mark : fur;
  const swing = Math.sin(gait * TAU) * breed.stride;
  const steady = swing + (swing < 0 ? -0.12 : 0.12);
  drawLeg(ctx, breed.hind, -steady, breed.apart, dog.far, dog.far, bg);
  drawLeg(ctx, breed.front, steady, breed.apart, dog.far, dog.far, bg);
  breed.tail(ctx, dog, wag);
  const body = tube(breed.body);
  cut(ctx, fur, bg, () => traceTube(ctx, body));
  drawLeg(ctx, breed.hind, steady, 0, fur, socks, fur);
  drawLeg(ctx, breed.front, -steady, 0, fur, socks, fur);
  if (breed === POODLE) {
    for (const [joints, turn] of [[breed.hind, steady], [breed.front, -steady]] as const) {
      const [hx, hy] = joints[0];
      const [x, y] = joints[2];
      cut(ctx, fur, bg, () => fluff(ctx, hx + (x - hx) * Math.cos(turn) - (y + 0.02 - hy) * Math.sin(turn) - (turn > 0 ? 0.06 : 0), hy + (x - hx) * Math.sin(turn) + (y + 0.02 - hy) * Math.cos(turn), 0.12));
    }
  }
  breed.skirt?.(ctx, dog);

  const n = body.x.length - 1;
  const length = body.s[n];
  const on = (s: number, v: number, grow = 1): Dot => {
    let i = 0;
    while (i < n - 1 && body.s[i + 1] < s) i++;
    const t = Math.max(0, Math.min(1, (s - body.s[i]) / (body.s[i + 1] - body.s[i] || 1)));
    const at = (values: number[]) => mix(values[i], values[i + 1], t);
    const d = at(body.r) * grow * v;
    return [at(body.x) + at(body.nx) * d, at(body.y) + at(body.ny) * d];
  };
  const clear = [cloth[1][0], ...colors.brights, ink, light].filter((color) => contrastRatio(color, bg) >= 1.4);
  const trim = contrastingColor(main, [pick([cloth[1][0], ink, light].filter((color) => contrastRatio(color, bg) >= 1.4), trimRoll) ?? ink, ...clear, light], 1.4);
  const wears = { coat: wear < 0.95, scarf: wear > 0.6, cap: wear < 0.22 || wear > 0.84 };
  const [from, to] = [breed.coat[0] * length, breed.coat[1] * length];
  const middle = body.r[Math.round(n * 0.4)];
  if (wears.coat) {
    const garment = () => {
      const along = range(from, to, 28);
      along.forEach((s) => ctx.lineTo(...on(s, 1, 1.1)));
      // Rounded at the back, cut higher in front of the hind leg and at the chest.
      [...along].reverse().forEach((s) => {
        const k = ((s - from) / (to - from)) * 2 - 1;
        ctx.lineTo(...on(s, 1 - 1.84 * (1 - Math.abs(k) ** 7) ** 0.5 + 0.1 * Math.cos(k * 5), 1.06));
      });
      ctx.closePath();
    };
    cut(ctx, main, bg, garment);
    ctx.save();
    ctx.beginPath();
    garment();
    ctx.clip();
    const repeat = 0.44;
    weave(ctx, cloth, [from - 0.05, to + 0.05, (-Math.PI / 2) * middle, (Math.PI / 2) * middle], repeat, (u, v) => on(u, Math.sin(v / middle) * 1.1));
    ctx.beginPath();
    garment();
    ctx.strokeStyle = trim;
    ctx.lineWidth = 0.075;
    ctx.stroke();
    ctx.restore();
    if (detail) {
      // Belly strap with a button
      const [sx, sy] = on(mix(from, to, 0.46), -0.62, 1.06);
      disc(ctx, bg, sx, sy, 0.05);
      disc(ctx, trim, sx, sy, 0.036);
    }
  }

  // Collar or scarf
  const neck = breed.collar * length;
  const [nx, ny] = on(neck, 0);
  const wrap = (width: number, grow: number) => () => {
    ctx.moveTo(...on(neck - width, 1, grow));
    ctx.quadraticCurveTo(...on(neck - width * 0.2, 0, grow), ...on(neck - width, -1, grow));
    ctx.lineTo(...on(neck + width, -1, grow));
    ctx.quadraticCurveTo(...on(neck + width * 1.8, 0, grow), ...on(neck + width, 1, grow));
    ctx.closePath();
  };
  if (wears.scarf) {
    const [ex, ey] = on(neck - 0.02, -0.3);
    for (const [turn, long] of [[0.55, 0.42], [0.1, 0.5]]) {
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(turn + swing * 0.3);
      const end = () => {
        ctx.moveTo(-0.075, 0);
        ctx.quadraticCurveTo(-0.11, long * 0.5, -0.09, long);
        ctx.lineTo(0.09, long);
        ctx.quadraticCurveTo(0.07, long * 0.5, 0.075, 0);
        ctx.closePath();
      };
      cut(ctx, main, bg, end);
      ctx.save();
      ctx.beginPath();
      end();
      ctx.clip();
      weave(ctx, cloth, [-0.12, 0.12, 0, long], 0.3, (u, v) => [u - 0.02 * Math.sin((v / long) * Math.PI), v]);
      ctx.restore();
      if (detail) stroke(ctx, cloth[1][0], 0.02, () => {
        for (const x of [-0.07, -0.035, 0, 0.035, 0.07]) {
          ctx.moveTo(x, long);
          ctx.lineTo(x, long + 0.055);
        }
      });
      ctx.restore();
    }
    cut(ctx, main, bg, wrap(0.095, 1.2));
    ctx.save();
    ctx.beginPath();
    wrap(0.095, 1.2)();
    ctx.clip();
    weave(ctx, cloth, [-0.3, 0.3, neck - 0.2, neck + 0.25], 0.3, (u, v) => on(v + 0.05 * (1 - (u / 0.2) ** 2), u / 0.16, 1.2));
    ctx.restore();
  } else {
    const band = contrastingColor(fur, [trim, main, light], 1.4);
    cut(ctx, band, bg, wrap(0.042, 1.06), 0.03);
    disc(ctx, bg, nx + 0.06, ny + 0.15, 0.06);
    disc(ctx, contrastingColor(bg, [nearestHue(colors.brights, 46), ink], 1.3), nx + 0.06, ny + 0.15, 0.042);
  }

  ctx.save();
  ctx.translate(breed.head.x, breed.head.y);
  ctx.rotate((mood - 0.5) * 0.24);
  breed.head.draw(ctx, dog);
  if (wears.cap) drawCap(ctx, cloth, breed.head.cap, colors);
  ctx.restore();
}

/** The collar's ring in the dog's own space. */
function ringOf(breed: Breed): Dot {
  const body = tube(breed.body);
  const i = Math.round((body.x.length - 1) * breed.collar) - 1;
  return [body.x[i] + body.nx[i] * body.r[i], body.y[i] + body.ny[i] * body.r[i]];
}

// ── Small things in between ─────────────────────────────────────────────────

function drawFiller(ctx: Ctx, rand: Rand, colors: Paint) {
  const [kind, tone, turn] = rolls(rand, 3);
  const color = pick(colors.brights, tone);
  ctx.rotate((turn - 0.5) * 1.6);
  if (kind < 0.42) {
    // Paw print
    const print = lerpColor(color, colors.bg, 0.25);
    ctx.fillStyle = print;
    ctx.beginPath();
    curve(ctx, [[0, -0.01], [0.1, 0.07], [0.07, 0.15], [0, 0.13], [-0.07, 0.15], [-0.1, 0.07]]);
    ctx.fill();
    for (const [x, y, a] of [[-0.125, -0.01, -0.5], [-0.045, -0.09, -0.15], [0.045, -0.09, 0.15], [0.125, -0.01, 0.5]]) disc(ctx, print, x, y, 0.034, 0.05, a);
  } else if (kind < 0.66) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const x of [-0.13, 0.13]) for (const y of [-0.05, 0.05]) {
      ctx.moveTo(x + 0.06, y);
      ctx.arc(x, y, 0.06, 0, TAU);
    }
    ctx.rect(-0.13, -0.042, 0.26, 0.084);
    ctx.fill();
  } else if (kind < 0.86) {
    disc(ctx, color, 0, 0, 0.12);
    stroke(ctx, colors.bg, 0.025, () => {
      ctx.arc(-0.14, 0, 0.12, -0.8, 0.8);
      ctx.moveTo(0.14 + 0.12 * Math.cos(Math.PI - 0.8), 0.12 * Math.sin(Math.PI - 0.8));
      ctx.arc(0.14, 0, 0.12, Math.PI - 0.8, Math.PI + 0.8);
    });
  } else {
    // A chewed stick
    stroke(ctx, colors.furs[0], 0.06, () => {
      ctx.moveTo(-0.2, 0.04);
      ctx.quadraticCurveTo(0, -0.04, 0.2, 0.02);
      ctx.moveTo(0.02, 0);
      ctx.lineTo(0.1, -0.1);
    });
  }
}

// scheme-mode: semantic — bg between the dogs, coats and leads from all fgColors, furs are tints
export const terrierTartanCoats: PatternGenerator = {
  name: 'terrier-tartan-coats',
  displayName: 'Terrier Tartan Coats',
  description:
    'Terriers, sausage dogs, whippets, poodles and corgis trot in all directions in woven tartan coats, scarves and bobble caps, their leads crossed and tangled. Dog walk, plaid, check, winter pets.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dogSize = getParam(options, paramDefs, 'dogSize');
    const tartanMix = getParam(options, paramDefs, 'tartanMix');
    const leads = getParam(options, paramDefs, 'leads');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.45);
    const brights = visible.length > 0 ? visible : fgColors;
    const tan = nearestHue(fgColors, 32);
    const colors: Paint = {
      bg,
      light,
      ink,
      shade: lerpColor(bg, contrastRatio(bg, ink) > 2 ? ink : light, 0.13),
      brights,
      furs: [lerpColor(nearestHue(fgColors, 20), ink, 0.45), lerpColor(tan, light, 0.3)],
    };

    const unit = (Math.min(width, height) / granularity) * SCALE * dogSize;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const detail = unit > 30;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    interface Walker {
      x: number;
      y: number;
      flip: 1 | -1;
      tilt: number;
      size: number;
      breed: Breed;
      ring: Dot;
      color: string;
      rand: Rand;
      lead: number[];
    }
    const walkers = new Map<string, Walker>();
    const [shiftX, shiftY, start] = [place(0)(), place(1)(), Math.floor(place(6)() * BREEDS.length)];
    const margin = 3;
    const rows = [Math.floor((-reachY - margin) / ROW) - 1, Math.ceil((reachY + margin) / ROW) + 1];
    const cols = [Math.floor((-reachX - margin) / COL) - 1, Math.ceil((reachX + margin) / COL) + 1];
    for (let row = rows[0]; row <= rows[1]; row++) {
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = place(2, col, row);
        const [jx, jy, flip, tilt, swap, grow, tone] = rolls(own, 7);
        // Neighbours are of different breeds.
        const index = start + col * 3 + row * 5 + (swap < 0.3 ? 1 : 0);
        const breed = BREEDS[((index % BREEDS.length) + BREEDS.length) % BREEDS.length];
        const size = breed.size * (0.92 + grow * 0.2);
        const facing = flip < 0.5 ? -1 : 1;
        const lean = (tilt - 0.5) * 0.36;
        const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
        const [x, y] = [(col + shiftX + (row & 1) * 0.5 + (jx - 0.5) * 0.16) * COL, (row + shiftY + (jy - 0.5) * 0.2) * ROW + 0.75];
        const [rx, ry] = ringOf(breed);
        const [fx, fy] = [rx * facing * size, ry * size];
        walkers.set(`${col},${row}`, {
          x,
          y,
          flip: facing,
          tilt: lean,
          size,
          breed,
          ring: [x + fx * cos - fy * sin, y + fx * sin + fy * cos],
          color: pick(brights, tone),
          rand: forkRand(own),
          lead: rolls(forkRand(own), 6),
        });
      }
    }

    // ── Leads: long swings behind the dogs that end in a loop for the hand
    const lead = (color: string, trace: () => void) => {
      stroke(ctx, bg, 0.075, trace);
      stroke(ctx, color, 0.04, trace);
    };
    for (const [key, walker] of walkers) {
      const [col, row] = key.split(',').map(Number);
      const [sway, rise, long, loop, tangle, end] = walker.lead;
      const [x, y] = walker.ring;
      const back = -walker.flip;
      const reach = 0.9 + leads * (1.6 + long * 1.5);
      const [ex, ey] = [x + back * reach * (0.75 + 0.3 * sway), y - 0.5 - reach * (0.2 + 0.4 * rise)];
      const other = walkers.get(`${col + back},${row}`);
      const size = 0.12 + 0.16 * leads * (0.6 + loop);
      const knot: Dot = [mix(x, ex, 0.5), mix(y, ey, 0.5) - 0.12];
      const angle = Math.atan2(ey - y, ex - x);
      const hand = (hx: number, hy: number, turn: number) => () => {
        ctx.moveTo(hx, hy);
        ctx.bezierCurveTo(hx + Math.cos(turn - 0.7) * 0.42, hy + Math.sin(turn - 0.7) * 0.42, hx + Math.cos(turn + 0.7) * 0.42, hy + Math.sin(turn + 0.7) * 0.42, hx, hy);
      };
      const loops = tangle < 0.25 + leads * 0.5;
      lead(walker.color, () => {
        ctx.moveTo(x, y);
        if (loops) {
          // One turn around itself on the way
          const [cx, cy] = knot;
          ctx.bezierCurveTo(x + back * 0.25, y - 0.5, cx - Math.cos(angle) * 0.4, cy + 0.35, cx, cy + size * 0.2);
          ctx.bezierCurveTo(cx + Math.cos(angle) * size * 2.4, cy - size * 0.6, cx + Math.cos(angle) * size * 0.8, cy - size * 3.2, cx - Math.cos(angle) * size * 0.4, cy - size * 1.6);
          ctx.bezierCurveTo(cx - Math.cos(angle) * size * 1.2, cy - size * 0.2, cx + Math.cos(angle) * 0.5, cy + 0.3, ex, ey);
        } else {
          ctx.bezierCurveTo(x + back * 0.3, y - 0.7, mix(x, ex, 0.55), y + 0.35 - sway * 0.5, ex, ey);
        }
      });
      lead(walker.color, hand(ex, ey, angle + (end - 0.5) * 0.8));
      disc(ctx, walker.color, ex, ey, 0.05);
      // Two leads wound around each other
      if (other && other.flip === back && leads > 0.35 && end < leads * 0.8) {
        const [ox, oy] = other.ring;
        const twist = range(0, 1, 40);
        const spot = (t: number, side: number): Dot => {
          const wave = Math.sin(t * Math.PI * 5) * 0.1 * Math.sin(t * Math.PI) * side;
          return [mix(x, ox, t), mix(y, oy, t) - 0.85 * Math.sin(t * Math.PI) + wave];
        };
        for (const [color, side] of [[other.color, 1], [walker.color, -1]] as const) lead(color, () => twist.forEach((t) => ctx.lineTo(...spot(t, side))));
      }
    }

    // ── Paw prints, bones and balls between the rows
    if (unit > 16) {
      for (const [key, walker] of walkers) {
        const [col, row] = key.split(',').map(Number);
        for (const k of [0, 1]) {
          const own = place(4, col, row, k);
          const [jx, jy] = rolls(own, 2);
          ctx.save();
          ctx.translate(walker.x + (k - 0.5) * 1.1 + (jx - 0.5) * 0.5 + 0.5, walker.y + 0.16 + jy * 0.12);
          drawFiller(ctx, own, colors);
          ctx.restore();
        }
      }
    }

    for (const walker of walkers.values()) {
      const { x, y, breed, size } = walker;
      if (Math.abs(x) > reachX + 1.8 || y < -reachY - 0.4 || y > reachY + 2.1) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(walker.tilt);
      disc(ctx, colors.shade, 0, 0.0, breed.width * size, 0.085);
      ctx.scale(walker.flip * size, size);
      drawDog(ctx, breed, walker.rand, tartanMix, colors, detail);
      ctx.restore();
    }
    ctx.restore();
  },
};
