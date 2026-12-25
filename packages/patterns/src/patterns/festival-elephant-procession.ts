import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'elephantSize', label: 'Elephant Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];

/** Height of a row and distance between two elephants, as shares of the canvas's short side. */
const ROW = 0.5;
const STEP = 0.62;
/** Where the feet touch the path, seen from the middle of a row. */
const PATH = 0.2;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

interface Paint {
  ink: string;
  pale: string;
  gold: string;
  skin: string[];
  cloth: string[];
  hides: string[];
}

/** A brush that knows the smallest line worth drawing at the current scale. */
interface Brush {
  ctx: Ctx;
  fine: number;
  fill: (points: readonly Pt[], color: string) => void;
  /** Fills with a thin dark outline. */
  form: (points: readonly Pt[], color: string) => void;
  line: (points: readonly Pt[], color: string, wide: number) => void;
  /** A tube with a dark outline. */
  tube: (points: readonly Pt[], color: string, wide: number) => void;
  dots: (points: readonly Pt[], color: string, size: number, gap: number) => void;
  disc: (x: number, y: number, r: number, color: string) => void;
}

function brushFor(ctx: Ctx, fine: number, ink: string): Brush {
  const rim = Math.max(0.011, fine);
  const fill = (points: readonly Pt[], color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx, points);
    ctx.fill();
  };
  const line = (points: readonly Pt[], color: string, wide: number, closed = false) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(wide, fine);
    ctx.beginPath();
    trace(ctx, points, closed);
    ctx.stroke();
  };
  return {
    ctx,
    fine,
    fill,
    form: (points, color) => {
      line(points, ink, rim * 2, true);
      fill(points, color);
    },
    line: (points, color, wide) => line(points, color, wide),
    tube: (points, color, wide) => {
      line(points, ink, wide + rim * 2);
      line(points, color, wide);
    },
    dots: (points, color, size, gap) => {
      if (size < fine * 0.75) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(size, fine);
      ctx.setLineDash([0.0001, Math.max(gap, fine * 2.4)]);
      ctx.beginPath();
      trace(ctx, points, false);
      ctx.stroke();
      ctx.setLineDash([]);
    },
    disc: (x, y, r, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(r, fine * 0.6), 0, TAU);
      ctx.fill();
    },
  };
}

const petal = (x: number, y: number, angle: number, long: number, wide: number): Pt[] => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const at = (u: number, v: number, corner?: 1): Pt => [x + c * u * long - s * v * wide, y + s * u * long + c * v * wide, corner];
  return [at(0, 0, 1), at(0.4, 0.5), at(0.75, 0.36), at(1, 0, 1), at(0.75, -0.36), at(0.4, -0.5)];
};

function flower(b: Brush, x: number, y: number, r: number, color: string, heart: string, count = 6) {
  if (r < b.fine * 2.2) {
    b.disc(x, y, r * 0.8, color);
    return;
  }
  for (let i = 0; i < count; i++) b.fill(petal(x, y, (i / count) * TAU - 0.5, r, r * 0.8), color);
  b.disc(x, y, r * 0.3, heart);
}

// ── Elephant ──

/** A place on the blanket: u runs from the tail to the head, v from the spine down to the hem. */
function onBlanket(u: number, v: number): [number, number] {
  const sink = 0.45 * v + 0.55 * (1 - Math.cos((v * Math.PI) / 2));
  const x = mix(-0.47, 0.21, u) + (u - 0.5) * 0.15 * Math.sin((v * Math.PI) / 2);
  const top = -1.025 + 0.1 * ((x + 0.1) / 0.45) ** 2;
  return [x, mix(top, -0.43 + 0.05 * Math.sin(Math.PI * u), sink)];
}
const mapped = (points: readonly Pt[]): Pt[] => points.map(([u, v, corner]) => [...onBlanket(u, v), corner]);
const strip = (v0: number, v1: number, u0 = 0, u1 = 1): Pt[] => {
  const steps = [0, 0.25, 0.5, 0.75, 1].map((t) => mix(u0, u1, t));
  return mapped([...steps.map((u, i): Pt => [u, v0, i % 4 ? undefined : 1]), ...steps.reverse().map((u, i): Pt => [u, v1, i % 4 ? undefined : 1])]);
};
const along = (v: number, u0 = 0, u1 = 1) => mapped([0, 0.25, 0.5, 0.75, 1].map((t): Pt => [mix(u0, u1, t), v]));

function drawBlanket(k: Brush, design: number, [a, b, c]: string[], paint: Paint, ornament: number) {
  const { ink, pale, gold } = paint;
  const rich = Math.round(mix(0, 2, ornament));
  k.form(strip(0, 1), a);
  const field = [0.12, 0.88, 0.1, 0.78] as const;
  const at = (s: number, t: number): [number, number] => [mix(field[0], field[1], s), mix(field[2], field[3], t)];
  const small = k.fine > 0.03;
  if (design === 0) {
    // A large round flower with a paisley in each corner
    const ring = (r: number, count: number, color: string, wide: number) => {
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * TAU;
        const p = (d: number, w: number, corner?: 1): Pt => [0.5 + Math.cos(angle) * d - Math.sin(angle) * w, 0.44 + (Math.sin(angle) * d + Math.cos(angle) * w) * 0.95, corner];
        k.fill(mapped([p(0, 0, 1), p(r * 0.6, wide), p(r, 0, 1), p(r * 0.6, -wide)]), color);
      }
    };
    ring(0.38, 8 + rich * 2, b, 0.085);
    ring(0.27, 8 + rich * 2, c, 0.065);
    ring(0.15, 8, pale, 0.045);
    k.disc(...onBlanket(0.5, 0.44), 0.028, gold);
    if (ornament > 0.45) for (const [u, v] of [[0.13, 0.12], [0.87, 0.12], [0.13, 0.76], [0.87, 0.76]]) flower(k, ...onBlanket(u, v), 0.05, gold, ink);
  } else if (design === 1) {
    const n = 2 + (rich > 0 ? 1 : 0);
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < n; i++) {
        const [u, v] = at((i + 0.5) / n, row * 0.52 + 0.22);
        const w = 0.6 / n;
        const drop = (size: number): Pt[] =>
          mapped([[u - 0.02 * size, v + 0.2 * size], [u - w * 0.45 * size, v + 0.08 * size], [u - w * 0.36 * size, v - 0.08 * size], [u + w * 0.12 * size, v - 0.16 * size], [u + w * 0.5 * size, v - 0.22 * size, 1], [u + w * 0.36 * size, v - 0.06 * size], [u + w * 0.42 * size, v + 0.1 * size], [u + w * 0.2 * size, v + 0.2 * size]]);
        k.fill(drop(1), i % 2 ? b : c);
        if (!small) {
          k.fill(drop(0.66), pale);
          k.fill(drop(0.4), i % 2 ? c : b);
        }
      }
    }
  } else if (design === 2) {
    const n = 4 + rich * 2;
    for (let j = 0; j < 4; j++) {
      const v = 0.1 + j * 0.19;
      const top = Array.from({ length: n * 2 + 1 }, (_, i): Pt => [mix(0.05, 0.95, i / (n * 2)), v + (i % 2 ? 0.07 : -0.03), 1]);
      const low = [...top].reverse().map(([u, w]): Pt => [u, w + 0.095, 1]);
      k.fill(mapped([...top, ...low]), [b, pale, c, gold][j]);
    }
  } else if (design === 3) {
    const n = 3 + rich;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < 3; j++) {
        const [u, v] = at((i + 0.5) / n, (j + 0.5) / 3);
        const [w, h] = [0.38 / n, 0.115];
        k.fill(mapped([[u - w, v, 1], [u, v - h, 1], [u + w, v, 1], [u, v + h, 1]]), (i + j) % 2 ? b : c);
        if (!small) flower(k, ...onBlanket(u, v), 0.034, (i + j) % 2 ? gold : pale, ink, 5);
      }
    }
  } else if (design === 4) {
    const n = 4 + rich;
    for (let i = 0; i < n; i++) {
      const [u0, u1] = [mix(0.06, 0.94, i / n), mix(0.06, 0.94, (i + 1) / n)];
      const u = (u0 + u1) / 2;
      k.fill(mapped([[u0, 0.03, 1], [u1, 0.03, 1], [u1, 0.4], [u1, 0.8, 1], [u0, 0.8, 1], [u0, 0.4]]), [b, a, c, a][i % 4]);
      for (let j = 0; j < 3; j++) flower(k, ...onBlanket(u, 0.17 + j * 0.24), 0.036, i % 2 ? gold : pale, i % 2 ? c : a, 5);
    }
  } else if (design === 5) {
    [b, pale, c, gold, a].forEach((color, i) => {
      const inset = i * 0.075;
      k.fill(mapped([[0.09 + inset, 0.07 + inset * 0.95, 1], [0.5, 0.07 + inset * 0.95], [0.91 - inset, 0.07 + inset * 0.95, 1], [0.91 - inset, 0.79 - inset * 0.95, 1], [0.5, 0.79 - inset * 0.95], [0.09 + inset, 0.79 - inset * 0.95, 1]]), color);
    });
    flower(k, ...onBlanket(0.5, 0.43), 0.06, b, pale, 8);
  } else {
    const n = 3 + rich;
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < n; i++) {
        const [x, y] = onBlanket(...at((i + (j % 2 ? 0.95 : 0.5)) / (n + 0.45), (j + 0.5) / 3));
        k.disc(x, y, 0.055, b);
        k.disc(x, y, 0.038, pale);
        k.disc(x, y, 0.022, j % 2 ? c : gold);
      }
    }
  }
  // Border, hem and tassels
  k.fill(strip(0.83, 1), b);
  k.line(along(0.83), gold, 0.02);
  k.line(along(0.985), gold, 0.02);
  k.dots(along(0.91, 0.03, 0.97), pale, 0.032, 0.062);
  k.line(mapped([[0.045, 0.02], [0.045, 0.45], [0.045, 0.82]]), gold, 0.018);
  k.line(mapped([[0.955, 0.02], [0.955, 0.45], [0.955, 0.82]]), gold, 0.018);
  const tassels = 7 + rich * 2;
  for (let i = 0; i < tassels; i++) {
    const [x, y] = onBlanket((i + 0.5) / tassels, 1.0);
    k.line([[x, y], [x, y + 0.045]], c, 0.016);
    k.disc(x, y + 0.055, 0.017, gold);
  }
}

const TRUNKS: readonly (readonly Pt[])[] = [
  [[0.62, -0.84], [0.77, -0.62], [0.81, -0.36], [0.76, -0.15], [0.86, -0.06], [0.94, -0.13]],
  [[0.62, -0.84], [0.82, -0.72], [0.98, -0.8], [1.02, -1.0], [0.94, -1.18], [1.0, -1.3]],
  [[0.62, -0.84], [0.79, -0.64], [0.86, -0.42], [0.99, -0.33], [1.09, -0.44]],
  [[0.62, -0.84], [0.79, -0.62], [0.79, -0.36], [0.91, -0.25], [0.99, -0.36], [0.91, -0.44]],
  [[0.62, -0.84], [0.76, -0.62], [0.77, -0.38], [0.7, -0.2], [0.58, -0.15]],
];

/** The outline of a trunk that gets thinner along a smooth line. */
function trunkOutline(spine: readonly Pt[], base: number, tip: number): { outline: Pt[]; ridge: Pt[]; end: Pt } {
  const [left, right, ridge]: Pt[][] = [[], [], []];
  const n = spine.length;
  const steps = (n - 1) * 3;
  const at = (i: number) => spine[Math.max(0, Math.min(n - 1, i))];
  const place = (s: number): [number, number] => {
    const i = Math.min(n - 2, Math.floor(s));
    const t = s - i;
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const curve = (axis: 0 | 1) => 0.5 * (2 * p1[axis] + (p2[axis] - p0[axis]) * t + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t + (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3);
    return [curve(0), curve(1)];
  };
  for (let i = 0; i <= steps; i++) {
    const [x, y] = place((i / steps) * (n - 1));
    const [x2, y2] = place(Math.min(n - 1, (i / steps) * (n - 1) + 0.05));
    const [x1, y1] = place(Math.max(0, (i / steps) * (n - 1) - 0.05));
    const long = Math.hypot(x2 - x1, y2 - y1) || 1;
    const wide = mix(base, tip, (i / steps) ** 0.75) / 2;
    const [nx, ny] = [(-(y2 - y1) / long) * wide, ((x2 - x1) / long) * wide];
    left.push([x + nx, y + ny, i === steps ? 1 : undefined]);
    right.push([x - nx, y - ny, i === steps ? 1 : undefined]);
    ridge.push([x - nx * 0.15, y - ny * 0.15]);
  }
  return { outline: [...left, ...right.reverse()], ridge, end: at(n - 1) };
}

function drawLeg(k: Brush, x: number, stride: number, lift: number, hide: string, band: string, paint: Paint, ornament: number) {
  const [foot, y] = [x + stride, -lift];
  k.form([[x - 0.1, -0.52, 1], [x + 0.1, -0.52, 1], [mix(x, foot, 0.45) + 0.088, -0.26 + y * 0.4], [foot + 0.095, y - 0.03], [foot + 0.09, y, 1], [foot - 0.085, y, 1], [foot - 0.085, y - 0.03], [mix(x, foot, 0.45) - 0.085, -0.26 + y * 0.4]], hide);
  if (k.fine < 0.03) for (const dx of [0.02, 0.055, 0.084]) k.disc(foot + dx, y - 0.016, 0.014, paint.pale);
  const [bx, by] = [mix(x, foot, 0.8), y - 0.11];
  k.fill([[bx - 0.09, by - 0.03, 1], [bx, by - 0.018], [bx + 0.092, by - 0.03, 1], [bx + 0.092, by + 0.024, 1], [bx, by + 0.036], [bx - 0.09, by + 0.024, 1]], band);
  if (ornament > 0.35) k.dots([[bx - 0.075, by + 0.002], [bx, by + 0.012], [bx + 0.08, by + 0.002]], paint.gold, 0.022, 0.042);
}

interface Beast {
  own: number[];
  colors: string[];
  hide: string;
  design: number;
  calf: boolean;
}

function drawElephant(k: Brush, { own, colors, hide, design, calf }: Beast, paint: Paint, ornament: number) {
  const { ink, pale, gold } = paint;
  const [a, b, c] = colors;
  const shade = lerpColor(hide, ink, 0.28);
  const step = Math.sin(own[0] * TAU) * 0.075;
  const lift = own[0] < 0.5 ? 0.05 : 0;
  k.tube([[-0.58, -0.8], [-0.68, -0.66], [-0.7, -0.46], [-0.665, -0.36]], hide, 0.026);
  k.fill(petal(-0.68, -0.38, 1.3 + own[1] * 0.4, 0.13, 0.07), ink);
  k.disc(-0.675, -0.385, 0.026, b);
  drawLeg(k, -0.29, -step, 0, shade, b, paint, ornament);
  drawLeg(k, 0.33, step + 0.03, 0.05 - lift, shade, b, paint, ornament);
  k.form([[-0.6, -0.55], [-0.6, -0.78], [-0.45, -0.95], [-0.12, -1.02], [0.16, -0.98], [0.36, -0.92], [0.46, -0.66], [0.32, -0.38], [-0.1, -0.31], [-0.48, -0.36]], hide);
  drawLeg(k, -0.46, step, 0, hide, b, paint, ornament);
  drawLeg(k, 0.2, -step, lift, hide, b, paint, ornament);
  k.fill([[-0.55, -0.62], [-0.4, -0.56], [0, -0.52], [0.3, -0.56], [0.34, -0.48], [0, -0.36], [-0.44, -0.4], [-0.56, -0.5]], hide);
  drawBlanket(k, design, colors, paint, ornament);
  // Collar with bells
  k.tube([[0.26, -0.98], [0.35, -0.74], [0.46, -0.52]], c, 0.055);
  if (ornament > 0.35) k.dots([[0.265, -0.96], [0.35, -0.74], [0.455, -0.53]], gold, 0.03, 0.055);
  for (const [x, y] of [[0.41, -0.47], [0.49, -0.44]]) {
    k.form([[x - 0.035, y + 0.045, 1], [x - 0.024, y], [x, y - 0.025], [x + 0.024, y], [x + 0.035, y + 0.045, 1]], gold);
    k.disc(x, y + 0.055, 0.013, ink);
  }
  // Head, trunk and tusk
  const { outline, ridge, end } = trunkOutline(pick(TRUNKS, own[2]), 0.23, 0.062);
  const head: Pt[] = [[0.32, -0.92], [0.4, -1.1], [0.52, -1.17], [0.64, -1.12], [0.71, -0.98], [0.75, -0.82], [0.74, -0.68], [0.63, -0.6], [0.5, -0.56], [0.38, -0.66]];
  k.form(head, hide);
  k.form(outline, hide);
  k.fill([[0.44, -1.0], [0.6, -1.08], [0.69, -0.96], [0.72, -0.82], [0.7, -0.72], [0.58, -0.66], [0.46, -0.72]], hide);
  if (k.fine < 0.02) for (let i = 6; i < ridge.length - 1; i += 2) k.line([[ridge[i][0] - 0.02, ridge[i][1] - 0.012], [ridge[i][0] + 0.022, ridge[i][1] + 0.008]], shade, 0.01);
  if (!calf || own[3] < 0.3) {
    const tusk = calf ? 0.4 : mix(0.75, 1.1, own[3]);
    k.form([[0.66, -0.68, 1], [0.76, -0.63], [0.76 + 0.13 * tusk, -0.62], [0.76 + 0.24 * tusk, -0.72, 1], [0.76 + 0.12 * tusk, -0.56], [0.72, -0.55], [0.64, -0.6, 1]], pale);
    k.fill([[0.655, -0.69, 1], [0.725, -0.65, 1], [0.705, -0.56, 1], [0.63, -0.59, 1]], gold);
  }
  // Painted face
  const cap: Pt[] = [[0.38, -1.05], [0.52, -1.165], [0.645, -1.11], [0.705, -0.97], [0.745, -0.8], [0.79, -0.61, 1], [0.7, -0.7], [0.63, -0.84, 1], [0.6, -0.95], [0.5, -0.98, 1], [0.44, -0.97]];
  k.fill(cap, a);
  k.line([[0.46, -0.975], [0.6, -0.95], [0.64, -0.83], [0.71, -0.69], [0.785, -0.62]], gold, 0.02);
  k.dots([[0.42, -1.05], [0.52, -1.125], [0.625, -1.075], [0.675, -0.96], [0.715, -0.8], [0.745, -0.71]], gold, 0.036, 0.062);
  flower(k, 0.575, -1.025, 0.055, pale, b, 6);
  if (ornament > 0.4) {
    k.dots(ridge.slice(4, ridge.length - 3), own[4] < 0.5 ? pale : c, 0.028, 0.075);
    k.dots([[0.52, -0.66], [0.6, -0.665], [0.655, -0.72]], pale, 0.02, 0.05);
  }
  k.fill([[0.55, -0.855], [0.6, -0.885], [0.655, -0.85, 1], [0.6, -0.832]], pale);
  k.disc(0.607, -0.857, 0.02, ink);
  k.line([[0.54, -0.875], [0.6, -0.915], [0.665, -0.87]], ink, 0.014);
  // Ear
  const flap = mix(-0.06, 0.06, own[5]);
  const long = mix(0.9, 1.08, own[6]);
  const ear = (size: number): Pt[] =>
    ([[0.47, -1.02], [0.32, -1.07], [0.15, -0.99], [0.1, -0.8], [0.17, -0.62], [0.29, -0.53], [0.37, -0.62], [0.44, -0.72], [0.49, -0.88]] as Pt[]).map(([x, y]): Pt => {
      const [dx, dy] = [(x - 0.47) * size * long, (y + 0.86) * size];
      return [0.47 + dx + dy * flap * 1.6 + (size - 1) * 0.12, -0.86 + dy + (size - 1) * -0.02];
    });
  k.form(ear(1), hide);
  k.fill(ear(0.74), own[4] < 0.5 ? lerpColor(hide, c, 0.7) : lerpColor(hide, pale, 0.35));
  if (ornament > 0.35) {
    k.dots([...ear(0.87)].slice(1, 8), own[4] < 0.5 ? gold : pale, 0.028, 0.06);
    flower(k, 0.29 + flap * 0.02, -0.82, mix(0.05, 0.09, ornament), own[4] < 0.5 ? pale : b, own[4] < 0.5 ? c : gold, 7);
  }
  // What the trunk carries
  if (own[2] >= 0.2 && own[2] < 0.6) {
    if (own[7] < 0.6) {
      k.line([[end[0], end[1]], [end[0] + 0.03, end[1] - 0.09]], lerpColor(paint.cloth[0], ink, 0.3), 0.018);
      flower(k, end[0] + 0.035, end[1] - 0.12, 0.085, b, gold, 7);
    } else {
      for (let i = 0; i < 7; i++) k.disc(end[0] + Math.sin(i * 0.7) * 0.02, end[1] + i * 0.036, 0.024, i % 2 ? gold : c);
    }
  }
}

// ── People ──

interface Person {
  skin: string;
  coat: string;
  sash: string;
  hat: string;
}

/** Head with a turban or tied hair, turned to the right. */
function drawHead(k: Brush, x: number, y: number, r: number, { skin, hat }: Person, paint: Paint, style: number) {
  k.form([[x - r * 0.8, y - r * 0.3], [x - r * 0.2, y - r], [x + r * 0.7, y - r * 0.7], [x + r * 0.95, y - r * 0.05], [x + r * 1.18, y + r * 0.18], [x + r * 0.9, y + r * 0.35], [x + r * 0.7, y + r * 0.85], [x, y + r], [x - r * 0.65, y + r * 0.6]], skin);
  if (k.fine < r * 0.22) {
    k.disc(x + r * 0.45, y - r * 0.02, r * 0.13, paint.ink);
    k.line([[x + r * 0.42, y + r * 0.5], [x + r * 0.7, y + r * 0.42]], paint.ink, r * 0.1);
  }
  if (style < 0.72) {
    k.form([[x - r * 1.05, y - r * 0.2], [x - r * 1.15, y - r * 0.9], [x - r * 0.3, y - r * 1.65], [x + r * 0.8, y - r * 1.35], [x + r * 1.05, y - r * 0.6], [x, y - r * 0.45]], hat);
    k.line([[x - r * 0.95, y - r * 0.4], [x, y - r * 0.85], [x + r * 0.95, y - r * 0.9]], paint.gold, r * 0.2);
    k.fill(petal(x + r * 0.45, y - r * 1.1, -1.7, r * 0.95, r * 0.55), paint.gold);
  } else {
    k.form([[x + r * 0.75, y - r * 0.65, 1], [x, y - r * 1.2], [x - r * 0.95, y - r * 0.75], [x - r * 1.5, y - r * 0.1], [x - r * 1.45, y + r * 0.6], [x - r * 0.85, y + r * 0.7], [x - r * 0.55, y - r * 0.2]], paint.ink);
    flower(k, x - r * 0.8, y - r * 0.5, r * 0.55, hat, paint.gold, 5);
  }
}

/** Somebody who sits on an elephant; the hips are at the given place. */
function drawRider(k: Brush, x: number, y: number, size: number, person: Person, paint: Paint, style: number) {
  const { ctx } = k;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  const own = { ...brushFor(ctx, k.fine / size, paint.ink) };
  own.form([[-0.11, 0.04, 1], [-0.1, -0.12], [-0.06, -0.23], [0.05, -0.23], [0.1, -0.12], [0.2, 0], [0.19, 0.06, 1], [0, 0.07]], person.coat);
  own.line([[-0.08, -0.17], [0.02, -0.08], [0.1, -0.03]], person.sash, 0.04);
  own.tube([[0.03, -0.18], [0.11, -0.09], [0.2, -0.12]], person.skin, 0.038);
  drawHead(own, 0.01, -0.31, 0.078, person, paint, style);
  ctx.restore();
}

/** Walkers between the elephants: drum, horn, flag, cymbals, basket and round fan. */
function drawWalker(k: Brush, role: number, person: Person, own: number[], paint: Paint) {
  const { ink, gold, pale } = paint;
  const { skin, coat, sash } = person;
  const step = own[0] < 0.5 ? 0.055 : -0.035;
  const dress = own[4] >= 0.72;
  if (role === 2 || role === 5) k.line([[0.115, -0.02], [0.12, -0.8]], lerpColor(gold, ink, 0.35), 0.017);
  if (dress) {
    k.form([[-0.045, -0.31, 1], [0.05, -0.31, 1], [0.1, -0.16], [0.15, -0.03, 1], [0.02, -0.012], [-0.13, -0.03, 1], [-0.085, -0.17]], coat);
    k.dots([[-0.115, -0.05], [0.02, -0.034], [0.135, -0.05]], gold, 0.022, 0.036);
    k.line([[-0.07, -0.2], [0.02, -0.19], [0.085, -0.2]], sash, 0.022);
    for (const x of [-0.04, 0.06]) k.fill([[x - 0.02, -0.016], [x + 0.05, -0.012], [x + 0.05, 0, 1], [x - 0.025, 0, 1]], skin);
  } else {
    k.tube([[-0.02, -0.24], [-0.03 - step, -0.12], [-0.045 - step * 1.7, -0.015]], pale, 0.042);
    k.tube([[0.02, -0.24], [0.045 + step, -0.12], [0.03 + step * 1.7, -0.015]], pale, 0.042);
    for (const x of [-0.045 - step * 1.7, 0.03 + step * 1.7]) k.fill([[x - 0.025, -0.02], [x + 0.03, -0.024], [x + 0.065, 0, 1], [x - 0.028, 0, 1]], ink);
  }
  k.form([[-0.065, -0.44], [0, -0.47], [0.06, -0.44], [0.062, -0.32], ...(dress ? ([[0.05, -0.28, 1], [-0.05, -0.28, 1]] as Pt[]) : ([[0.095, -0.17, 1], [-0.095, -0.17, 1]] as Pt[])), [-0.062, -0.32]], dress ? sash : coat);
  if (!dress) k.line([[-0.06, -0.31], [0, -0.3], [0.06, -0.31]], sash, 0.028);
  k.line([[-0.05, -0.44], [0.015, -0.38], [0.055, -0.32]], dress ? gold : sash, 0.018);
  drawHead(k, 0.008, -0.525, 0.052, person, paint, own[4]);
  const arm = (points: Pt[]) => {
    k.tube(points, dress ? skin : coat, 0.03);
    k.disc(points[points.length - 1][0], points[points.length - 1][1], 0.021, skin);
  };
  if (role === 0) {
    k.form([[-0.01, -0.35, 1], [0.08, -0.385], [0.17, -0.35, 1], [0.17, -0.22, 1], [0.08, -0.185], [-0.01, -0.22, 1]], sash === gold ? coat : sash);
    for (const x of [0.02, 0.065, 0.11]) k.line([[x, -0.36], [x + 0.022, -0.21]], gold, 0.01);
    k.fill([[0.17, -0.35], [0.19, -0.285], [0.17, -0.22], [0.15, -0.285]], pale);
    arm([[-0.04, -0.42], [-0.02, -0.33], [0.045, -0.37]]);
    arm([[0.045, -0.42], [0.13, -0.42], [0.185, -0.34]]);
  } else if (role === 1) {
    const horn: Pt[] = [[0.07, -0.505, 1], [0.14, -0.5], [0.22, -0.55], [0.25, -0.65], [0.2, -0.77, 1], [0.31, -0.74, 1], [0.305, -0.62], [0.255, -0.5], [0.15, -0.465], [0.07, -0.49, 1]];
    k.form(horn, gold);
    k.dots([[0.13, -0.483], [0.235, -0.535], [0.278, -0.64]], ink, 0.012, 0.05);
    arm([[0.04, -0.42], [0.11, -0.4], [0.16, -0.47]]);
  } else if (role === 2) {
    k.form([[0.12, -0.8, 1], [-0.02, -0.785], [-0.13, -0.76], [-0.24, -0.79, 1], [-0.19, -0.71, 1], [-0.24, -0.63, 1], [-0.12, -0.62], [0, -0.645], [0.12, -0.63, 1]], sash);
    flower(k, 0.0, -0.713, 0.055, pale, coat, 8);
    k.disc(0.12, -0.815, 0.02, gold);
    arm([[0.04, -0.42], [0.09, -0.36], [0.118, -0.43]]);
  } else if (role === 3) {
    arm([[0.045, -0.42], [0.12, -0.44], [0.16, -0.5]]);
    arm([[-0.04, -0.42], [0.04, -0.35], [0.13, -0.38]]);
    k.form([[0.12, -0.52], [0.21, -0.55], [0.225, -0.52], [0.14, -0.485]], gold);
    k.form([[0.1, -0.37], [0.19, -0.4], [0.205, -0.37], [0.12, -0.335]], gold);
  } else if (role === 4) {
    k.form([[-0.085, -0.655, 1], [0.105, -0.655, 1], [0.07, -0.59], [0.01, -0.58], [-0.05, -0.59]], gold);
    for (let i = 0; i < 5; i++) flower(k, -0.06 + i * 0.035, -0.675 - (i % 2) * 0.03, 0.036, [sash, pale, coat][i % 3], gold, 5);
    arm([[0.05, -0.42], [0.12, -0.5], [0.085, -0.62]]);
  } else {
    k.disc(0.12, -0.83, 0.108, ink);
    k.disc(0.12, -0.83, 0.096, sash);
    for (let i = 0; i < 12; i++) k.fill(petal(0.12, -0.83, (i / 12) * TAU, 0.085, 0.036), i % 2 ? pale : gold);
    k.disc(0.12, -0.83, 0.028, coat);
    arm([[0.04, -0.42], [0.09, -0.36], [0.118, -0.43]]);
  }
}

// ── On the backs ──

function drawSeat(k: Brush, kind: number, [a, b, c]: string[], people: Person[], paint: Paint, own: number[], ornament: number) {
  const { ink, gold, pale } = paint;
  const y = -1.0;
  const base: Pt[] = [[-0.36, y + 0.02, 1], [-0.12, y - 0.01], [0.14, y + 0.02, 1], [0.17, y - 0.09, 1], [-0.12, y - 0.075], [-0.4, y - 0.09, 1]];
  if (kind === 0 || kind === 3) {
    // A small pavilion on four posts
    const top = y - 0.4;
    k.fill([[-0.34, y - 0.07, 1], [0.11, y - 0.07, 1], [0.11, top, 1], [-0.34, top, 1]], withAlpha(ink, 0.22));
    drawRider(k, -0.11, y - 0.09, 0.78, people[0], paint, own[1]);
    k.form(base, b);
    k.dots([[-0.35, y - 0.035], [-0.12, y - 0.035], [0.13, y - 0.035]], gold, 0.03, 0.055);
    for (const x of [-0.345, 0.115]) k.tube([[x, y - 0.08], [x, top]], gold, 0.026);
    if (kind === 0) {
      k.form([[-0.44, top + 0.02, 1], [-0.12, top + 0.035], [0.21, top + 0.02, 1], [0.13, top - 0.05], [0.06, top - 0.13], [-0.06, top - 0.19], [-0.115, top - 0.27, 1], [-0.17, top - 0.19], [-0.29, top - 0.13], [-0.36, top - 0.05]], a);
      k.line([[-0.3, top - 0.1], [-0.2, top - 0.02]], c, 0.02);
      k.line([[0.07, top - 0.1], [-0.03, top - 0.02]], c, 0.02);
      k.line([[-0.115, top - 0.2], [-0.115, top - 0.01]], c, 0.02);
    } else {
      k.form([[-0.45, top + 0.02, 1], [0.22, top + 0.02, 1], [0.13, top - 0.08, 1], [0.05, top - 0.09, 1], [0.02, top - 0.17, 1], [-0.25, top - 0.17, 1], [-0.28, top - 0.09, 1], [-0.36, top - 0.08, 1]], c);
      k.fill([[-0.27, top - 0.1, 1], [0.04, top - 0.1, 1], [0.03, top - 0.125, 1], [-0.26, top - 0.125, 1]], gold);
      k.form([[-0.22, top - 0.17, 1], [-0.01, top - 0.17, 1], [-0.115, top - 0.26, 1]], a);
    }
    k.disc(-0.115, top - (kind === 0 ? 0.29 : 0.28), 0.024, gold);
    k.dots([[-0.41, top + 0.03], [-0.12, top + 0.045], [0.19, top + 0.03]], gold, 0.036, 0.055);
  } else {
    // An open seat under a parasol, or two riders with fans
    drawRider(k, -0.19, y - 0.08, 0.76, people[0], paint, own[1]);
    if (kind === 2) drawRider(k, 0.03, y - 0.08, 0.7, people[1], paint, own[2]);
    k.form(base, b);
    k.dots([[-0.35, y - 0.035], [-0.12, y - 0.035], [0.13, y - 0.035]], gold, 0.03, 0.055);
    const top = y - (kind === 1 ? 0.47 : 0.455);
    const px = kind === 1 ? 0.02 : -0.08;
    k.line([[px, y - 0.09], [px, top - 0.13]], gold, 0.02);
    const wide = kind === 1 ? 0.33 : 0.27;
    const rim = (u: number): Pt => [px + u * wide, top + 0.055 * u * u, 1];
    k.form([rim(-1), [px - wide * 0.72, top - 0.09], [px, top - 0.16], [px + wide * 0.72, top - 0.09], rim(1), [px, top + 0.015]], a);
    for (const [u0, u1, color] of [[-0.62, -0.22, b], [0.22, 0.62, c]] as const) k.fill([[px, top - 0.155, 1], [px + wide * u0 * 0.86, top - 0.07], rim(u0), [px + (wide * (u0 + u1)) / 2, top + 0.02], rim(u1), [px + wide * u1 * 0.86, top - 0.07]], color);
    const fringe = 7 + Math.round(ornament * 4);
    for (let i = 0; i <= fringe; i++) {
      const [x, fy] = rim((i / fringe) * 2 - 1);
      k.line([[x, fy], [x, fy + 0.035]], i % 2 ? pale : gold, 0.018);
    }
    k.disc(px, top - 0.175, 0.024, gold);
  }
}

/** Swags of marigolds with leaves and bells, hung between two rows. */
function drawGarland(k: Brush, from: number, to: number, wide: number, y: number, paint: Paint, leaf: string) {
  const { cloth, gold, pale, ink } = paint;
  for (let i = from; i <= to; i++) {
    const x = i * wide;
    const beads = 13;
    for (let j = 1; j < beads; j++) {
      const t = j / beads;
      const [bx, by] = [x + t * wide, y + Math.sin(Math.PI * t) * 0.042];
      if (j % 3 === 0) k.fill(petal(bx, by + 0.004, 1.57, 0.036, 0.018), leaf);
      k.disc(bx, by, 0.0118, j % 2 ? gold : cloth[wrapIndex(i, cloth.length)]);
    }
    k.fill(petal(x, y + 0.004, 1.95, 0.05, 0.024), leaf);
    k.fill(petal(x, y + 0.004, 1.19, 0.05, 0.024), leaf);
    k.line([[x, y], [x, y + 0.045]], gold, 0.004);
    k.fill([[x - 0.012, y + 0.062, 1], [x - 0.008, y + 0.046], [x, y + 0.04], [x + 0.008, y + 0.046], [x + 0.012, y + 0.062, 1]], gold);
    k.disc(x, y, 0.0205, ink);
    flower(k, x, y, 0.024, cloth[wrapIndex(i + 1, cloth.length)], pale, 8);
  }
}

// scheme-mode: semantic — every foreground dresses the elephants, hides from ink and pale, tints of bg for the arcade
export const festivalElephantProcession: PatternGenerator = {
  name: 'festival-elephant-procession',
  displayName: 'Festival Elephant Procession',
  description:
    'Decorated elephants walk in rows with painted faces, embroidered blankets, small pavilions, parasols and bells, with riders, calves, drummers and horn players under marigold garlands. Indian festival parade, Kerala, Jaipur.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const elephantSize = getParam(options, paramDefs, 'elephantSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const crowd = getParam(options, paramDefs, 'crowd');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const strong = single ? [lerpColor(ink, pale, 0.12), lerpColor(ink, pale, 0.68), lerpColor(ink, pale, 0.34)] : withoutColor(withoutColor(pool, ink), pale);
    const gold = single ? lerpColor(pale, ink, 0.14) : lerpColor(nearestHue(strong, 44), pale, 0.12);
    const cool = single ? ink : nearestHue(strong, 230);
    const hide = lerpColor(lerpColor(ink, pale, night ? 0.6 : 0.46), cool, single ? 0 : 0.18);
    const warm = hasWarmth([bg, ...fgColors]);
    const paint: Paint = {
      ink,
      pale,
      gold,
      cloth: strong,
      // Natural skin tones, used only when the palette itself is warm
      skin: warm ? ['#8a5533', '#a86c43', '#6f4227'] : [lerpColor(pale, ink, 0.3), lerpColor(pale, ink, 0.42)],
      hides: [hide, lerpColor(hide, ink, 0.18), lerpColor(hide, pale, 0.2)],
    };
    const leaf = single ? lerpColor(ink, pale, 0.4) : nearestHue(strong, 130);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftRoll, designRoll, colorRoll, wayRoll] = rolls(place(0), 4);
    const plain = brushFor(ctx, thin, ink);
    const rows = Math.ceil(halfY / ROW) + 1;

    for (let row = -rows; row < rows; row++) {
      const cy = (row + 0.5) * ROW;
      if (Math.abs(cy) > halfY + ROW) continue;
      const own = rolls(place(1, row), 4);
      const way = wrapIndex(row, 2) === (wayRoll < 0.5 ? 0 : 1) ? 1 : -1;
      ctx.save();
      ctx.translate(0, cy);

      // ── A quiet arcade behind the row ──
      const tone = strong[wrapIndex(row + Math.floor(colorRoll * 9), strong.length)];
      const wall = lerpColor(bg, tone, night ? 0.22 : single ? 0.12 : 0.2);
      const open = lerpColor(bg, tone, night ? 0.08 : single ? 0.03 : 0.07);
      ctx.fillStyle = wall;
      ctx.fillRect(-halfX, -ROW / 2 - thin, halfX * 2, ROW + thin * 2);
      const bay = 0.31;
      const lead = (shiftRoll + own[0]) * bay;
      for (let i = Math.floor((-halfX - lead) / bay) - 1; i * bay + lead < halfX + bay; i++) {
        const x = i * bay + lead;
        const arch: Pt[] = [[x - 0.115, PATH, 1], [x - 0.115, -0.02, 1], [x - 0.125, -0.05], [x - 0.09, -0.085, 1], [x - 0.085, -0.115], [x - 0.045, -0.13, 1], [x - 0.03, -0.155], [x, -0.185, 1], [x + 0.03, -0.155], [x + 0.045, -0.13, 1], [x + 0.085, -0.115], [x + 0.09, -0.085, 1], [x + 0.125, -0.05], [x + 0.115, -0.02, 1], [x + 0.115, PATH, 1]];
        plain.fill(arch, open);
        plain.line([[x + bay / 2, -0.09], [x + bay / 2, PATH]], open, 0.007);
        flower(plain, x + bay / 2, -0.135, 0.021, open, wall, 8);
      }

      // ── Path with petals and a woven border ──
      const road = lerpColor(bg, gold, night ? 0.34 : 0.5);
      ctx.fillStyle = road;
      ctx.fillRect(-halfX, PATH - 0.012, halfX * 2, ROW / 2 - PATH + 0.012 + thin);
      const band = contrastingColor(road, [tone, ink], 1.4);
      ctx.fillStyle = band;
      ctx.fillRect(-halfX, 0.229, halfX * 2, 0.021 + thin);
      const tooth = 0.032;
      ctx.fillStyle = contrastingColor(band, [gold, pale, ink], 1.5);
      ctx.beginPath();
      for (let i = Math.floor(-halfX / tooth) - 1; i * tooth < halfX + tooth; i++) {
        ctx.moveTo(i * tooth, 0.247);
        ctx.lineTo((i + 0.5) * tooth, 0.232);
        ctx.lineTo((i + 1) * tooth, 0.247);
      }
      ctx.fill();
      for (let i = Math.floor(-halfX / 0.05) - 1; i * 0.05 < halfX + 0.05; i++) {
        const [a, b, c, d] = rolls(place(2, i, row), 4);
        plain.fill(petal((i + a) * 0.05, mix(0.2, 0.222, b), c * TAU, 0.014, 0.01), d < 0.5 ? tone : pick(strong, c));
      }

      // ── The procession ──
      const slots = Array.from({ length: Math.ceil((halfX * 2) / STEP) + 4 }, (_, i) => Math.floor(-halfX / STEP) - 1 + i);
      const shift = (shiftRoll - 0.5) * STEP + wrapIndex(row, 2) * STEP * 0.5 + (own[1] - 0.5) * 0.16;
      const colorsAt = (col: number, offset: number) => {
        const at = col + row * 2 + offset + Math.floor(colorRoll * 13);
        const hop = strong.length > 4 ? 2 : 1;
        return [0, 1, 2].map((i) => strong[wrapIndex(at + i * hop, strong.length)]);
      };
      const personFor = (roll: number[], seat: number): Person => {
        const [coat, sash, hat] = colorsAt(Math.floor(roll[0] * 40), seat);
        return { skin: pick(paint.skin, roll[1]), coat, sash, hat };
      };
      const perform = (x: number, y: number, size: number, draw: (k: Brush) => void) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size * way, size);
        draw(brushFor(ctx, thin / size, ink));
        ctx.restore();
      };
      const company = mix(0.12, 1, (crowd - 0.3) / 0.7);
      for (const col of slots) {
        const x = col * STEP + shift;
        if (!seen(x, cy, 0.5)) continue;
        // Walkers farther away go behind the elephants
        for (let i = 1; i < 4; i++) {
          const roll = rolls(place(3, col, row, i), 7);
          if (roll[6] > company) continue;
          const at = x - way * STEP * 0.5 + (i - 2) * 0.075 + mix(-0.02, 0.02, roll[2]);
          perform(at, PATH - 0.004, mix(0.225, 0.25, roll[3]), (k) => drawWalker(k, wrapIndex(Math.floor(roll[5] * 6) + i + col, 6), personFor(roll, i), roll, paint));
        }
      }
      for (const col of slots) {
        const x = col * STEP + shift;
        if (!seen(x, cy, 0.5)) continue;
        const roll = rolls(place(4, col, row), 12);
        const size = 0.247 * elephantSize * mix(0.94, 1.05, roll[8]);
        const colors = colorsAt(col, 0);
        const index = Math.floor(designRoll * 7) + col + row * 3;
        ctx.fillStyle = withAlpha(ink, 0.16);
        ctx.beginPath();
        ctx.ellipse(x, PATH + 0.012, size * 0.72, 0.011, 0, 0, TAU);
        ctx.fill();
        perform(x - way * 0.02, PATH + 0.012, size, (k) => {
          drawSeat(k, wrapIndex(index + Math.floor(roll[9] * 2) * 2, 4), colors, [personFor(roll.slice(2), 1), personFor(roll.slice(4), 2)], paint, roll.slice(5), ornament);
          drawElephant(k, { own: roll, colors, hide: pick(paint.hides, roll[10]), design: wrapIndex(index * 2 + 1, 7), calf: false }, paint, ornament);
          drawRider(k, 0.34, -1.05, 0.7, personFor(roll.slice(6), 3), paint, roll[11] * 0.7);
        });
      }
      for (const col of slots) {
        const x = col * STEP + shift - way * STEP * 0.5;
        if (!seen(x, cy, 0.4)) continue;
        const roll = rolls(place(5, col, row), 12);
        if (wrapIndex(col + row + Math.floor(own[2] * 3), 3) === 0) {
          perform(x + way * 0.015, PATH + 0.021, 0.128 * Math.sqrt(elephantSize), (k) =>
            drawElephant(k, { own: roll, colors: colorsAt(col, 3), hide: paint.hides[2], design: Math.floor(roll[9] * 7), calf: true }, paint, ornament),
          );
        } else {
          const lead = rolls(place(3, col, row, 0), 6);
          perform(x, PATH + 0.021, mix(0.27, 0.295, lead[3]), (k) => drawWalker(k, wrapIndex(col * 5 + row + Math.floor(own[3] * 6), 6), personFor(lead, 0), lead, paint));
        }
      }
      ctx.restore();
    }

    for (let row = -rows; row < rows; row++) {
      if (Math.abs(row * ROW) > halfY + 0.1) continue;
      const wide = 0.19;
      const from = Math.floor(-halfX / wide) - 1;
      ctx.fillStyle = withAlpha(ink, 0.18);
      ctx.fillRect(-halfX, row * ROW, halfX * 2, 0.006);
      drawGarland(plain, from, Math.ceil(halfX / wide) + 1, wide, row * ROW + 0.004, paint, leaf);
    }
    ctx.restore();
  },
};
