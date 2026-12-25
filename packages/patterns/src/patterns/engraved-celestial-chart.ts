import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest, tossLayout, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'motifSize', label: 'Motif Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lineDensity', label: 'Line Density', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rays', label: 'Rays', min: 10, max: 28, step: 2, defaultValue: 18 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two large motifs, as a share of the canvas's short side. */
const STEP_X = 0.8;
const STEP_Y = 0.57;
type Ctx = CanvasRenderingContext2D;
type Pair = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const bump = (x: number, y: number, rx: number, ry: number) => Math.exp(-((x / rx) ** 2) - (y / ry) ** 2);

function smooth(knots: readonly Pair[], closed = false, steps = 8): Point[] {
  const count = knots.length;
  const at = (i: number) => (closed ? knots[((i % count) + count) % count] : knots[Math.max(0, Math.min(count - 1, i))]);
  const points: Point[] = [];
  for (let k = 0; k < (closed ? count : count - 1); k++) {
    const [a, b, c, d] = [at(k - 1), at(k), at(k + 1), at(k + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (axis: 0 | 1) =>
        0.5 * (2 * b[axis] + (c[axis] - a[axis]) * t + (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t + (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
      points.push({ x: spline(0), y: spline(1) });
    }
  }
  if (!closed) points.push({ x: knots[count - 1][0], y: knots[count - 1][1] });
  return points;
}

function tracePoints(ctx: Ctx, points: readonly Point[], close = true) {
  points.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

/** A copper plate that is cut with lines of changing width, in the measure of one motif. */
interface Plate {
  ctx: Ctx;
  /** Lines and the light parts of a figure. On a dark ground the figure is printed light, with dark lines in it. */
  ink: string;
  paper: string;
  /** Second ink inside a figure */
  accent: string;
  /** Ground, main ink and second ink of the open sky */
  sky: string;
  free: string;
  second: string;
  /** Distance between two parallel lines */
  gap: number;
  /** Width of the thinnest line */
  thin: number;
  rays: number;
}

/** Lines that swell with `width(point, t)`; a line breaks off where its width falls to nothing. */
function traceSwelling(ctx: Ctx, points: readonly Point[], width: (point: Point, t: number) => number, thinnest: number) {
  const last = points.length - 1;
  let run: { left: Point; right: Point }[] = [];
  const finish = () => {
    if (run.length > 1) {
      run.forEach(({ left }, i) => (i === 0 ? ctx.moveTo(left.x, left.y) : ctx.lineTo(left.x, left.y)));
      for (let i = run.length - 1; i >= 0; i--) ctx.lineTo(run[i].right.x, run[i].right.y);
      ctx.closePath();
    }
    run = [];
  };
  points.forEach((point, i) => {
    const w = width(point, i / last);
    if (w <= 0) {
      finish();
      return;
    }
    const [from, to] = [points[Math.max(0, i - 1)], points[Math.min(last, i + 1)]];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const half = Math.max(w, thinnest) / 2;
    const [nx, ny] = [(-(to.y - from.y) / length) * half, ((to.x - from.x) / length) * half];
    run.push({ left: { x: point.x + nx, y: point.y + ny }, right: { x: point.x - nx, y: point.y - ny } });
  });
  finish();
}

/** One contour stroke: thin at its ends, thick at `swell`. */
function stroke({ ctx, ink, thin }: Plate, knots: readonly Pair[], width: number, color = ink, swell = 0.5) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceSwelling(ctx, smooth(knots), (_, t) => width * (0.15 + 0.85 * Math.sin(Math.PI * (t < swell ? (t / swell) * 0.5 : 0.5 + ((t - swell) / (1 - swell)) * 0.5))), thin);
  ctx.fill();
}

/** Shade with a family of lines; `tone` goes from 0 (paper) to 1 (nearly solid). */
function shade({ ctx, ink, gap, thin }: Plate, lines: readonly (readonly Point[])[], tone: (x: number, y: number) => number, color = ink) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const line of lines) {
    traceSwelling(ctx, line, ({ x, y }) => {
      const dark = tone(x, y);
      return dark < 0.07 ? 0 : gap * Math.min(0.8, 0.08 + dark * 0.72);
    }, thin);
  }
  ctx.fill();
}

const steps = (from: number, to: number, count: number) => Array.from({ length: count + 1 }, (_, i) => mix(from, to, i / count));

/** Level lines over a round form; `bow` lets their middle hang down. */
const levels = (gap: number, r: number, bow: number): Point[][] =>
  steps(-r - bow, r, Math.ceil((2 * r + bow) / gap)).map((y) => steps(-r, r, 40).map((x) => ({ x, y: y + bow * (1 - (x / r) ** 2) })));
const slanted = (gap: number, r: number, angle: number): Point[][] =>
  steps(-r, r, Math.ceil((2 * r) / gap)).map((v) =>
    steps(-r, r, 36).map((u) => ({ x: u * Math.cos(angle) - v * Math.sin(angle), y: u * Math.sin(angle) + v * Math.cos(angle) })),
  );
const arcs = (gap: number, x: number, y: number, from: number, to: number, start: number, end: number): Point[][] =>
  steps(from, to, Math.max(1, Math.round((to - from) / gap))).map((r) => steps(start, end, 40).map((a) => ({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r })));

function clipped({ ctx }: Plate, trace: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
  draw();
  ctx.restore();
}

function fill({ ctx }: Plate, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.fill();
}

function outline({ ctx, ink }: Plate, trace: () => void, width: number, color = ink) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

const disc = (ctx: Ctx, x: number, y: number, r: number) => () => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

// ── Large motifs, each inside a circle of radius 1 ──────────────────────────

function drawSun(plate: Plate) {
  const { ctx, second, sky, ink, thin, rays } = plate;
  const R = 0.56;
  const base = 0.61;
  const half = (Math.PI / rays) * 0.92 * base;
  for (let i = 0; i < rays; i++) {
    const wavy = i % 2 === 1;
    const tip = wavy ? 0.93 : 1.0;
    /** `u` runs from -1 to 1 across the ray, `t` from the disc to the tip. */
    const at = (t: number, u: number): Point => {
      const y = -mix(base, tip, t);
      const sway = wavy ? Math.sin(t * TAU * 1.15) * half * 0.62 * (0.35 + t * 0.65) : 0;
      const wide = half * (wavy ? 1.06 * (1 - t ** 1.6) : 1 - t);
      return { x: sway + u * wide, y };
    };
    const edge = (u: number) => steps(0, 1, 18).map((t) => at(t, u));
    ctx.save();
    ctx.rotate((i / rays) * TAU);
    const shape = () => tracePoints(ctx, [...edge(-1), ...edge(1).reverse()]);
    fill(plate, sky, shape);
    const lines = Math.max(2, Math.floor(half / plate.gap));
    ctx.fillStyle = second;
    ctx.beginPath();
    for (let k = 0; k <= lines; k++) {
      const u = (k + 0.35) / (lines + 0.35);
      traceSwelling(ctx, edge(u), (_, t) => (half / lines) * (1 - t * 0.9) * mix(0.35, 0.72, u), thin * 0.6);
      if (k % 2 === 0) traceSwelling(ctx, edge(-u * 0.92), (_, t) => (t > 0.55 - u * 0.2 ? 0 : (half / lines) * (0.32 - t * 0.4)), thin * 0.6);
    }
    ctx.fill();
    outline(plate, shape, Math.max(thin, 0.012), second);
    ctx.restore();
  }
  fill(plate, sky, disc(ctx, 0, 0, base));
  outline(plate, disc(ctx, 0, 0, base), Math.max(thin, 0.012), second);
  // Beaded rim
  fill(plate, second, () => {
    const beads = Math.max(24, rays * 3);
    for (let i = 0; i < beads; i++) disc(ctx, Math.cos((i / beads) * TAU) * (base + R) * 0.502, Math.sin((i / beads) * TAU) * (base + R) * 0.502, 0.011)();
  });
  fill(plate, plate.paper, disc(ctx, 0, 0, R));
  ctx.save();
  ctx.scale(R, R);
  drawFace({ ...plate, gap: plate.gap / R, thin: thin / R });
  ctx.restore();
  outline(plate, disc(ctx, 0, 0, R), Math.max(thin, 0.018), ink);
}

/** A calm round face that fills a circle of radius 1. */
function drawFace(plate: Plate) {
  const { ctx, ink, paper, accent, gap } = plate;
  const tone = (x: number, y: number) => {
    const side = Math.abs(x);
    return clamp01(
      0.05 +
        0.62 * clamp01(Math.hypot(x + 0.34, y + 0.36) - 0.42) +
        0.42 * bump(side - 0.33, y + 0.2, 0.2, 0.12) +
        0.5 * bump(x - 0.13, y + 0.02, 0.06, 0.24) +
        0.35 * bump(x, y - 0.3, 0.16, 0.05) +
        0.35 * bump(x, y - 0.62, 0.2, 0.06) -
        0.3 * bump(side - 0.46, y - 0.24, 0.17, 0.15) -
        0.4 * bump(x + 0.02, y - 0.1, 0.06, 0.2),
    );
  };
  clipped(plate, disc(ctx, 0, 0, 1), () => {
    shade(plate, levels(gap, 1, 0.24), tone);
    shade(plate, slanted(gap, 1, 1.0), (x, y) => clamp01((tone(x, y) - 0.42) * 1.5));
  });
  for (const side of [-1, 1]) {
    const eye = () => tracePoints(ctx, smooth([[side * 0.13, -0.1], [side * 0.24, -0.2], [side * 0.38, -0.21], [side * 0.54, -0.1], [side * 0.38, -0.045], [side * 0.24, -0.05]], true));
    fill(plate, paper, eye);
    clipped(plate, eye, () => {
      fill(plate, ink, disc(ctx, side * 0.33 + 0.015, -0.135, 0.085));
      fill(plate, paper, disc(ctx, side * 0.33 - 0.015, -0.165, 0.026));
    });
    stroke(plate, [[side * 0.1, -0.07], [side * 0.22, -0.2], [side * 0.38, -0.225], [side * 0.58, -0.08]], 0.05);
    stroke(plate, [[side * 0.14, -0.09], [side * 0.28, -0.03], [side * 0.42, -0.035], [side * 0.54, -0.09]], 0.024);
    stroke(plate, [[side * 0.16, -0.25], [side * 0.32, -0.32], [side * 0.5, -0.24]], 0.022);
    stroke(plate, [[side * 0.08, -0.31], [side * 0.2, -0.42], [side * 0.4, -0.46], [side * 0.64, -0.3]], 0.075, ink, 0.4);
    // Rosy cheeks as small spirals of the second ink
    const curl: Pair[] = Array.from({ length: 13 }, (_, i) => [side * 0.5 + Math.cos(i * 0.72) * i * 0.0105 * side, 0.22 + Math.sin(i * 0.72) * i * 0.0105]);
    stroke(plate, curl, 0.03, accent);
  }
  stroke(plate, [[0.09, -0.3], [0.06, -0.12], [0.075, 0.02], [0.14, 0.13], [0.1, 0.19]], 0.04, ink, 0.7);
  stroke(plate, [[-0.13, 0.12], [-0.12, 0.19], [-0.05, 0.2], [0.0, 0.225], [0.05, 0.2], [0.11, 0.19]], 0.045);
  const mouth = () => {
    ctx.moveTo(-0.23, 0.41);
    ctx.quadraticCurveTo(-0.07, 0.325, 0, 0.365);
    ctx.quadraticCurveTo(0.07, 0.325, 0.23, 0.41);
    ctx.quadraticCurveTo(0.12, 0.54, 0, 0.545);
    ctx.quadraticCurveTo(-0.12, 0.54, -0.23, 0.41);
    ctx.closePath();
  };
  fill(plate, accent, mouth);
  stroke(plate, [[-0.27, 0.39], [-0.12, 0.425], [0, 0.415], [0.12, 0.425], [0.27, 0.39]], 0.035, paper);
  stroke(plate, [[-0.29, 0.37], [-0.26, 0.41], [-0.21, 0.415]], 0.03);
  stroke(plate, [[0.29, 0.37], [0.26, 0.41], [0.21, 0.415]], 0.03);
  stroke(plate, [[-0.13, 0.7], [0, 0.745], [0.13, 0.7]], 0.03);
}

function drawMoon(plate: Plate) {
  const { ctx, ink, paper, second, gap } = plate;
  ctx.translate(-0.1, 0);
  const profile: Pair[] = [
    [0.52, 0.8], [0.3, 0.66], [0.2, 0.5], [0.24, 0.41], [0.19, 0.34], [0.12, 0.3], [0.21, 0.235], [0.13, 0.195], [0.2, 0.13], [0.13, 0.07],
    [0.31, -0.01], [0.24, -0.09], [0.12, -0.2], [0.1, -0.32], [0.15, -0.48], [0.29, -0.66], [0.52, -0.82],
  ];
  const outer = steps(-0.32 * Math.PI, -1.68 * Math.PI, 60).map((a) => ({ x: Math.cos(a) * 0.97, y: Math.sin(a) * 0.97 }));
  const shape = () => tracePoints(ctx, [...outer, ...smooth(profile)]);
  // Halo of short rays behind the back of the crescent
  ctx.fillStyle = second;
  ctx.beginPath();
  const halo = plate.rays * 2;
  for (let i = 0; i < halo; i++) {
    const a = mix(-1.62, -0.38, (i + 0.5) / halo) * Math.PI;
    const far = i % 2 ? 1.13 : 1.22;
    traceSwelling(ctx, steps(1.02, far, 5).map((r) => ({ x: Math.cos(a) * r, y: Math.sin(a) * r })), (_, t) => 0.026 * (1 - t), plate.thin * 0.7);
  }
  ctx.fill();
  fill(plate, paper, shape);
  const tone = (x: number, y: number) => {
    const r = Math.hypot(x, y);
    return clamp01(0.06 + 0.85 * clamp01((r - 0.5) * 1.5) * (0.55 + 0.45 * Math.sin(y * 1.4 + 0.5)) + 0.3 * bump(x + 0.02, y + 0.14, 0.17, 0.1) + 0.28 * bump(x - 0.08, y - 0.24, 0.07, 0.14) + 0.4 * clamp01(Math.abs(y) - 0.62) - 0.25 * bump(x + 0.18, y - 0.16, 0.16, 0.16));
  };
  clipped(plate, shape, () => {
    shade(plate, arcs(gap, 0.42, 0, 0.16, 1.45, Math.PI * 0.5, Math.PI * 1.5), tone);
    shade(plate, slanted(gap, 1.1, 0.7), (x, y) => clamp01((tone(x, y) - 0.5) * 1.6));
  });
  // Sleeping eye with lashes, brow, nostril and mouth
  stroke(plate, [[-0.24, -0.13], [-0.14, -0.05], [-0.02, -0.05], [0.07, -0.12]], 0.045);
  for (const [x, y, dx, dy] of [[-0.2, -0.09, -0.06, 0.07], [-0.13, -0.05, -0.035, 0.085], [-0.05, -0.04, 0.0, 0.09], [0.02, -0.07, 0.04, 0.075]]) {
    stroke(plate, [[x, y], [x + dx * 0.4, y + dy * 0.6], [x + dx, y + dy]], 0.024, ink, 0.1);
  }
  stroke(plate, [[-0.27, -0.24], [-0.13, -0.32], [0.05, -0.29]], 0.05, ink, 0.6);
  stroke(plate, [[0.12, 0.05], [0.16, 0.03], [0.2, 0.05]], 0.03);
  stroke(plate, [[0.2, 0.205], [0.1, 0.215], [0.01, 0.19]], 0.03, ink, 0.2);
  fill(plate, plate.accent, () => {
    for (let i = 0; i < 7; i++) disc(ctx, -0.2 + Math.cos((i / 6) * TAU) * (i ? 0.055 : 0), 0.14 + Math.sin((i / 6) * TAU) * (i ? 0.055 : 0), 0.014)();
  });
  outline(plate, shape, Math.max(plate.thin, 0.024));
}

/** Puffs of cloud with curled shading on the side away from the light. */
function drawCloud(plate: Plate, puffs: readonly (readonly [number, number, number])[], line: number) {
  const { ctx, ink, paper, gap } = plate;
  const all = (grow: number) => () => puffs.forEach(([x, y, r]) => disc(ctx, x, y, r + grow)());
  fill(plate, ink, all(line));
  fill(plate, paper, all(0));
  puffs.forEach(([x, y, r], i) => {
    clipped(plate, disc(ctx, x, y, r), () => {
      for (const [ox, oy, or] of puffs.slice(i + 1)) if (Math.hypot(ox - x, oy - y) < or + r) fill(plate, paper, disc(ctx, ox, oy, or));
      shade(plate, arcs(gap, x, y, r * 0.32, r * 0.97, -0.5, 2.5), (px, py) => {
        const near = puffs.slice(i + 1).some(([ox, oy, or]) => Math.hypot(ox - px, oy - py) < or);
        return near ? 0 : clamp01((((px - x) * 0.6 + (py - y) * 0.8) / r) * 0.8 - 0.02);
      });
      const curl: Pair[] = steps(-2.6, 0.5, 8).map((a) => [x + Math.cos(a) * r * 0.985, y + Math.sin(a) * r * 0.985]);
      stroke(plate, curl, line * 1.5);
    });
  });
}

function drawWind(plate: Plate) {
  const { ctx, ink, paper, second, gap } = plate;
  ctx.translate(-0.3, 0.02);
  drawCloud(plate, [[-0.42, 0.16, 0.25], [-0.24, -0.38, 0.2], [-0.5, -0.12, 0.23], [0.1, -0.44, 0.17]], 0.018);
  // Breath
  ctx.fillStyle = second;
  ctx.beginPath();
  const lines = 9;
  for (let i = 0; i < lines; i++) {
    const u = (i / (lines - 1)) * 2 - 1;
    const long = 0.98 - Math.abs(u) * 0.25 - (i % 2) * 0.16;
    const path = steps(0, 1, 26).map((t) => ({ x: 0.5 + t * long, y: 0.15 + u * (0.03 + t * 0.36) + Math.sin(t * 9 + u * 1.6) * 0.035 * t }));
    traceSwelling(ctx, path, (_, t) => 0.042 * Math.sin(Math.PI * (0.12 + t * 0.88)), plate.thin * 0.8);
  }
  ctx.fill();
  const profile: Pair[] = [
    [-0.12, -0.5], [0.16, -0.43], [0.29, -0.25], [0.29, -0.13], [0.41, -0.02], [0.36, 0.055], [0.4, 0.09], [0.47, 0.12], [0.43, 0.155], [0.47, 0.2],
    [0.38, 0.24], [0.33, 0.35], [0.17, 0.46], [-0.1, 0.46], [-0.36, 0.3], [-0.45, -0.02], [-0.36, -0.36],
  ];
  const head = () => tracePoints(ctx, smooth(profile, true));
  fill(plate, paper, head);
  const tone = (x: number, y: number) =>
    clamp01(0.05 + 0.75 * clamp01(Math.hypot(x - 0.05, y + 0.12) - 0.26) + 0.45 * bump(x - 0.18, y + 0.1, 0.13, 0.08) + 0.4 * bump(x - 0.36, y - 0.3, 0.12, 0.08) - 0.5 * bump(x - 0.14, y - 0.12, 0.15, 0.13));
  clipped(plate, head, () => {
    shade(plate, arcs(gap, 0.13, 0.13, gap, 0.95, 0, TAU), tone);
    shade(plate, slanted(gap, 0.9, 0.9), (x, y) => clamp01((tone(x, y) - 0.4) * 1.6));
  });
  // Puffed cheek, narrowed eye, brow, nostril, lips
  stroke(plate, [[0.0, 0.0], [-0.08, 0.14], [0.0, 0.3], [0.16, 0.34]], 0.03);
  stroke(plate, [[0.32, 0.02], [0.3, 0.06], [0.24, 0.05]], 0.026);
  stroke(plate, [[0.1, -0.08], [0.17, -0.12], [0.26, -0.09]], 0.04);
  stroke(plate, [[0.1, -0.05], [0.18, -0.035], [0.25, -0.065]], 0.02);
  stroke(plate, [[0.02, -0.17], [0.13, -0.25], [0.27, -0.2]], 0.055, ink, 0.4);
  fill(plate, ink, () => ctx.ellipse(0.455, 0.158, 0.02, 0.028, 0.2, 0, TAU));
  outline(plate, head, Math.max(plate.thin, 0.022));
  // Curls
  for (const [x, y, r, turn] of [[-0.34, 0.24, 0.13, 1], [-0.42, 0.04, 0.14, 1], [-0.4, -0.17, 0.14, 1], [-0.28, -0.35, 0.14, 1], [-0.1, -0.46, 0.14, 1], [0.09, -0.47, 0.12, -1], [-0.22, -0.18, 0.11, -1], [-0.28, 0.06, 0.1, -1]]) {
    fill(plate, paper, disc(ctx, x, y, r));
    const spiral: Pair[] = Array.from({ length: 15 }, (_, i) => {
      const a = i * 0.75 * turn + 1;
      return [x + Math.cos(a) * r * (0.1 + (i / 14) * 0.9), y + Math.sin(a) * r * (0.1 + (i / 14) * 0.9)];
    });
    stroke(plate, spiral, r * 0.26, ink, 0.75);
  }
  drawCloud(plate, [[-0.62, 0.42, 0.18], [0.26, 0.6, 0.15], [-0.36, 0.52, 0.22], [0.02, 0.58, 0.21]], 0.018);
}

function drawShip(plate: Plate) {
  const { ctx, ink, paper, sky, free, second, accent, gap } = plate;
  ctx.translate(0, 0.06);
  const line = Math.max(plate.thin, 0.018);
  const mast = (x: number, top: number) => stroke(plate, [[x, 0.42], [x, top]], 0.032, free, 0.2);
  // Rigging behind the sails
  for (const [a, b] of [[[-0.74, 0.2], [-0.42, -0.62]], [[-0.1, 0.3], [0.02, -0.86]], [[0.95, -0.02], [0.42, -0.6]], [[0.95, -0.02], [0.02, -0.86]], [[0.42, -0.6], [0.02, 0.24]]] as const) {
    stroke(plate, [a, [mix(a[0], b[0], 0.5), mix(a[1], b[1], 0.5) + 0.01], b], 0.012, free);
  }
  for (const [x, top] of [[-0.42, -0.72], [0.02, -0.96], [0.42, -0.7]]) mast(x, top);
  const sail = (x: number, y0: number, y1: number, w0: number, w1: number) => {
    const at = (u: number, v: number): Point => {
      const belly = Math.sin(Math.PI * (0.12 + v * 0.76)) * 0.13;
      return { x: x + u * mix(w0, w1, v) + belly * (1 - 0.35 * u), y: mix(y0, y1, v) + (1 - u * u) * 0.05 * (v - 0.4) };
    };
    const shape = () => tracePoints(ctx, [...steps(0, 1, 12).map((v) => at(-1, v)), ...steps(-1, 1, 12).map((u) => at(u, 1)), ...steps(1, 0, 12).map((v) => at(1, v))]);
    fill(plate, paper, shape);
    const count = Math.max(4, Math.round((w0 + w1) / gap));
    shade(plate, steps(-1, 1, count).slice(1, -1).map((u) => steps(0, 1, 16).map((v) => at(u, v))), (px, py) => {
      const v = (py - y0) / (y1 - y0);
      const u = (px - x) / mix(w0, w1, v);
      return clamp01(0.1 + 0.5 * u + 0.55 * bump(v, 0, 0.22, 1) + 0.3 * clamp01(v - 0.78) * 4);
    });
    outline(plate, shape, line);
    stroke(plate, [[x - w0 * 1.12, y0], [x + w0 * 1.12, y0]], 0.032, free);
  };
  sail(-0.42, -0.56, -0.28, 0.13, 0.17);
  sail(-0.42, -0.24, 0.1, 0.18, 0.22);
  sail(0.42, -0.56, -0.26, 0.13, 0.17);
  sail(0.42, -0.22, 0.12, 0.17, 0.21);
  sail(0.02, -0.8, -0.44, 0.17, 0.23);
  sail(0.02, -0.4, 0.06, 0.24, 0.29);
  // Pennants
  for (const [x, top] of [[-0.42, -0.72], [0.02, -0.96], [0.42, -0.7]]) {
    fill(plate, second, () => {
      ctx.moveTo(x, top);
      ctx.bezierCurveTo(x - 0.1, top - 0.06, x - 0.14, top + 0.05, x - 0.27, top);
      ctx.lineTo(x - 0.2, top + 0.045);
      ctx.lineTo(x - 0.27, top + 0.09);
      ctx.bezierCurveTo(x - 0.14, top + 0.13, x - 0.1, top + 0.02, x, top + 0.08);
      ctx.closePath();
    });
  }
  // Hull
  stroke(plate, [[0.6, 0.24], [0.98, -0.06]], 0.045, free, 0.2);
  const hull = () => {
    ctx.moveTo(-0.86, 0.02);
    ctx.lineTo(-0.52, 0.06);
    ctx.lineTo(-0.48, 0.24);
    ctx.quadraticCurveTo(0, 0.34, 0.46, 0.22);
    ctx.lineTo(0.5, 0.1);
    ctx.lineTo(0.78, 0.08);
    ctx.quadraticCurveTo(0.72, 0.5, 0.5, 0.8);
    ctx.lineTo(-0.62, 0.8);
    ctx.quadraticCurveTo(-0.8, 0.5, -0.86, 0.02);
    ctx.closePath();
  };
  fill(plate, paper, hull);
  clipped(plate, hull, () => {
    const planks = steps(0, 1, Math.max(5, Math.round(0.7 / gap))).map((v) => steps(-0.9, 0.85, 30).map((x) => ({ x, y: mix(0.02, 0.8, v) + 0.12 * (1 - (x / 0.9) ** 2) })));
    shade(plate, planks, (x, y) => clamp01(0.3 + 0.7 * clamp01(y - 0.2) + 0.35 * clamp01(x - 0.2)));
    stroke(plate, [[-0.88, 0.2], [-0.4, 0.38], [0.1, 0.43], [0.76, 0.26]], 0.05, accent);
    fill(plate, paper, () => [-0.5, -0.25, 0, 0.25, 0.48].forEach((x) => ctx.rect(x - 0.045, 0.49 - x * x * 0.16, 0.09, 0.075)));
    fill(plate, ink, () => [-0.5, -0.25, 0, 0.25, 0.48].forEach((x) => ctx.rect(x - 0.026, 0.507 - x * x * 0.16, 0.052, 0.042)));
  });
  outline(plate, hull, line * 1.2);
  // Sea
  const wave = (y: number, shift: number): Point[] => steps(-1.02, 1.02, 48).map((x) => ({ x, y: y + Math.abs(Math.sin(x * 5.2 + shift)) * -0.07 }));
  const rowsOfSea = 4;
  for (let i = 0; i < rowsOfSea; i++) {
    const crest = wave(0.7 + i * 0.085, i * 1.1);
    const end = (x: number) => Math.sqrt(clamp01(1 - (x / (1.03 - i * 0.1)) ** 2));
    fill(plate, sky, () => {
      const seen = crest.filter(({ x }) => end(x) > 0);
      tracePoints(ctx, [...seen, { x: seen[seen.length - 1].x, y: 0.98 }, { x: seen[0].x, y: 0.98 }]);
    });
    ctx.fillStyle = free;
    ctx.beginPath();
    traceSwelling(ctx, crest, ({ x }) => (end(x) <= 0 ? 0 : 0.034 * end(x)), plate.thin);
    for (const down of [0.03, 0.055]) {
      traceSwelling(ctx, crest.map(({ x, y }) => ({ x, y: y + down })), ({ x }) => (Math.sin(x * 10.4 + i * 2.2) < 0.1 ? 0 : 0.014 * end(x)), plate.thin * 0.8);
    }
    ctx.fill();
  }
}

function drawComet(plate: Plate) {
  const { ctx, free, second } = plate;
  ctx.translate(0.48, 0.4);
  const lines = Math.max(9, Math.min(17, Math.round(0.24 / plate.gap)));
  for (const [color, from] of [[second, 0], [free, 1]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = from; i < lines; i += 2) {
      const u = (i / (lines - 1)) * 2 - 1;
      const long = 1.72 - Math.abs(u) * 0.55 - (i % 3) * 0.12;
      const path = steps(0, 1, 34).map((t) => {
        const angle = Math.PI + 0.72 + t * 0.42 + u * 0.13 * (0.6 + t);
        const r = 0.2 + t * long * 0.86;
        const ripple = Math.sin(t * 7 + i) * 0.012 * t;
        return { x: Math.cos(angle) * r - Math.sin(angle) * ripple, y: Math.sin(angle) * r + Math.cos(angle) * ripple };
      });
      traceSwelling(ctx, path, (_, t) => 0.05 * Math.sin(Math.PI * (0.25 + 0.75 * t)), plate.thin * 0.8);
    }
    ctx.fill();
  }
  ctx.scale(0.42, 0.42);
  drawStar({ ...plate, thin: plate.thin / 0.42, gap: plate.gap / 0.42 }, 12, true);
}

const LARGE: readonly { draw: (plate: Plate) => void; radius: number; turn: number }[] = [
  { draw: drawSun, radius: 0.39, turn: 0.16 },
  { draw: drawShip, radius: 0.28, turn: 0.12 },
  { draw: drawMoon, radius: 0.27, turn: 0.4 },
  { draw: drawWind, radius: 0.31, turn: 0.2 },
  { draw: drawComet, radius: 0.27, turn: 0.5 },
];

// ── Small motifs ────────────────────────────────────────────────────────────

/** Star whose points have a light and a dark side. */
function drawStar(plate: Plate, points: number, hub: boolean) {
  const { ctx, ink, paper, free, second, sky } = plate;
  const tip = (i: number) => (i % 4 === 0 ? 1 : i % 2 === 0 ? 0.66 : 0.3);
  const at = (i: number, r: number): Pair => [Math.sin((i / (points * 2)) * TAU) * r, -Math.cos((i / (points * 2)) * TAU) * r];
  const order = Array.from({ length: points }, (_, i) => i * 2).sort((a, b) => tip(a) - tip(b));
  for (const i of order) {
    const reach = (i / 2) % 2 === 0 ? 1 : 0.62;
    const [p, l, r] = [at(i, reach), at(i - 1, 0.24), at(i + 1, 0.24)];
    const kite = () => {
      ctx.moveTo(0, 0);
      ctx.lineTo(l[0], l[1]);
      ctx.lineTo(p[0], p[1]);
      ctx.lineTo(r[0], r[1]);
      ctx.closePath();
    };
    fill(plate, paper, kite);
    fill(plate, ink, () => {
      ctx.moveTo(0, 0);
      ctx.lineTo(p[0], p[1]);
      ctx.lineTo(r[0], r[1]);
      ctx.closePath();
    });
    outline(plate, kite, Math.max(plate.thin, 0.03), free);
  }
  if (hub) {
    fill(plate, sky, disc(ctx, 0, 0, 0.27));
    outline(plate, disc(ctx, 0, 0, 0.27), Math.max(plate.thin, 0.045), free);
    fill(plate, second, disc(ctx, 0, 0, 0.15));
  }
}

function drawPlanet(plate: Plate, ringed: boolean) {
  const { ctx, ink, paper, second, gap } = plate;
  const r = ringed ? 0.55 : 0.8;
  const band = (from: number, to: number) => {
    for (const rx of [1, 0.86, 0.76]) {
      ctx.strokeStyle = second;
      ctx.lineWidth = Math.max(plate.thin, rx === 0.86 ? 0.02 : 0.05);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, rx * 0.27, 0, from, to);
      ctx.stroke();
    }
  };
  if (ringed) band(Math.PI, TAU);
  fill(plate, paper, disc(ctx, 0, 0, r));
  clipped(plate, disc(ctx, 0, 0, r), () => {
    const tone = (x: number, y: number) => clamp01((Math.hypot(x + r * 0.4, y + r * 0.45) / r - 0.45) * 0.75);
    shade(plate, levels(gap, r, 0.3 * r), tone);
    shade(plate, slanted(gap, r, 1.1), (x, y) => clamp01((tone(x, y) - 0.45) * 1.6));
  });
  outline(plate, disc(ctx, 0, 0, r), Math.max(plate.thin, 0.05), ink);
  if (ringed) band(0, Math.PI);
}

// scheme-mode: semantic — bg is the paper, the strongest foreground the main ink, one more foreground the second ink
export const engravedCelestialChart: PatternGenerator = {
  name: 'engraved-celestial-chart',
  displayName: 'Engraved Celestial Chart',
  description:
    'A copper engraving of the sky: a sun with a calm face, a sleeping moon, winds that blow from clouds, comets, stars and a ship under sail, shaded only with swelling lines. Antique astronomy, tarot, old map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const motifSize = getParam(options, paramDefs, 'motifSize');
    const lineDensity = getParam(options, paramDefs, 'lineDensity');
    const rays = Math.round(getParam(options, paramDefs, 'rays') / 2) * 2;
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const ink = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const seconds = withoutColor(fgColors, ink).filter((color) => contrastRatio(color, bg) >= 2.6);
    const secondRoll = whole();
    const second = seconds.length > 0 ? seconds[Math.floor(secondRoll * seconds.length)] : ink;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [line, light] = night ? [bg, ink] : [ink, bg];
    const accent = contrastRatio(second, light) >= 1.7 ? second : line;

    const unit = Math.min(width, height) / granularity;
    const spacing = Math.max(2.6, Math.max(3.4, 0.0115 * Math.hypot(unit, 90)) / lineDensity);
    const thinnest = Math.max(0.7, Math.min(1.1, unit * 0.0016));
    const plateFor = (scale: number): Plate => ({ ctx, ink: line, paper: light, accent, sky: bg, free: ink, second, gap: spacing / scale, thin: thinnest / scale, rays });

    // ── Places of the large motifs
    const [slideX, slideY] = [whole(), whole()];
    const first = Math.floor(whole() * LARGE.length);
    const [aX, aY] = [STEP_X * unit * (0.8 + 0.2 * motifSize), STEP_Y * unit * (0.8 + 0.2 * motifSize)];
    const visible = pictureTest(options, { unit: 1 });
    const large: { x: number; y: number; r: number; kind: number; random: Rand }[] = [];
    const rows = Math.ceil(height / aY / 2) + 2;
    const cols = Math.ceil(width / aX / 2) + 2;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = placeOf(1, row, col);
        const kind = (((col + row * 2 + first) % LARGE.length) + LARGE.length) % LARGE.length;
        const x = (col + slideX + (Math.abs(row) % 2) * 0.5 + (random() - 0.5) * 0.12) * aX;
        const y = (row + slideY + (random() - 0.5) * 0.12) * aY;
        const r = LARGE[kind].radius * motifSize * unit;
        if (visible(x, y, r * 1.3 + unit * 0.4)) large.push({ x, y, r, kind, random });
      }
    }

    // ── Circles and meridians of the chart, with a graduated scale
    ctx.save();
    ctx.translate(width / 2, height / 2);
    const [hubX, hubY] = [(whole() - 0.5) * 1.4 * unit, (0.75 + whole() * 0.5) * unit * (whole() < 0.5 ? -1 : 1)];
    const reach = Math.hypot(width / 2 + Math.abs(hubX), height / 2 + Math.abs(hubY));
    const nearest = Math.hypot(Math.max(0, Math.abs(hubX) - width / 2), Math.max(0, Math.abs(hubY) - height / 2));
    const ringStep = 0.36 * unit;
    ctx.strokeStyle = second;
    ctx.lineCap = 'butt';
    for (let k = Math.max(1, Math.floor(nearest / ringStep)); k * ringStep <= reach; k++) {
      const r = k * ringStep;
      const scale = k % 2 === 0;
      ctx.lineWidth = thinnest * 1.15;
      ctx.setLineDash(scale ? [] : [unit * 0.012, unit * 0.012]);
      ctx.beginPath();
      ctx.arc(hubX, hubY, r, 0, TAU);
      if (scale) {
        ctx.moveTo(hubX + r + unit * 0.022, hubY);
        ctx.arc(hubX, hubY, r + unit * 0.022, 0, TAU);
        const ticks = Math.round((TAU * r) / (unit * 0.02) / 10) * 10;
        for (let i = 0; i < ticks; i++) {
          const a = (i / ticks) * TAU;
          const [cos, sin] = [Math.cos(a), Math.sin(a)];
          if (!visible(hubX + cos * r, hubY + sin * r, unit * 0.05)) continue;
          ctx.moveTo(hubX + cos * r, hubY + sin * r);
          const out = r + unit * (i % 10 === 0 ? 0.044 : 0.022);
          ctx.lineTo(hubX + cos * out, hubY + sin * out);
        }
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineWidth = thinnest;
    ctx.beginPath();
    const meridians = 24;
    for (let i = 0; i < meridians; i++) {
      const a = ((i + 0.5) / meridians) * TAU;
      ctx.moveTo(hubX + Math.cos(a) * ringStep, hubY + Math.sin(a) * ringStep);
      ctx.lineTo(hubX + Math.cos(a) * reach, hubY + Math.sin(a) * reach);
    }
    ctx.stroke();
    ctx.restore();

    // ── Planets and stars between them
    const small = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.02,
      tiers: [
        { radius: 0.085, jitter: 0.2 },
        { radius: 0.036, jitter: 0.3, fill: 0.8 },
        { radius: 0.011, jitter: 0.3, fill: 0.4 },
      ].filter(({ radius }) => radius * unit >= 3),
      accept: (x, y, r) => large.every((item) => Math.hypot(item.x + width / 2 - x, item.y + height / 2 - y) > item.r * 0.99 + r),
    });
    for (const item of small) {
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.scale(item.r, item.r);
      const roll = item.rand();
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(0, 0, item.r < 0.02 * unit ? 1.6 : 1.12, 0, TAU);
      ctx.fill();
      const plate = plateFor(item.r);
      if (item.r > 0.06 * unit) {
        ctx.rotate((item.rand() - 0.5) * 0.7);
        if (roll < 0.62) drawPlanet(plate, roll < 0.4);
        else drawStar(plate, 8, true);
      } else if (item.r > 0.02 * unit) {
        ctx.rotate((item.rand() - 0.5) * 0.5);
        drawStar(roll < 0.35 ? { ...plate, ink: night ? bg : second, paper: night ? second : bg, free: second } : plate, 4, false);
      } else {
        fill(plate, roll < 0.5 ? second : ink, disc(ctx, 0, 0, 0.62));
      }
      ctx.restore();
    }

    for (const { x, y, r, kind, random } of large) {
      const { draw, turn } = LARGE[kind];
      const [flip, lean] = [random(), random()];
      ctx.save();
      ctx.translate(width / 2 + x, height / 2 + y);
      ctx.scale(r, r);
      // Clear the chart lines around the motif
      if (kind !== 4) fill(plateFor(r), bg, disc(ctx, 0, 0, kind === 0 ? 0.66 : 0.98));
      if (flip < 0.5) ctx.scale(-1, 1);
      ctx.rotate((lean - 0.5) * turn);
      draw(plateFor(r));
      ctx.restore();
    }
  },
};
