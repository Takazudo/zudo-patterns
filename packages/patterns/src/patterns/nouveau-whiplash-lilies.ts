import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stemFlow', label: 'Stem Flow', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'bloomSize', label: 'Bloom Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'frame', label: 'Frame', min: 0.3, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type XY = readonly [number, number];

const HERO = 0.88;
const SIDE = 0.44;
const TALL = 0.95;
const GUTTER = 0.035;

function spline(points: readonly XY[], steps = 14): Point[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const curve: Point[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const mix = (k: 0 | 1) =>
        0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3);
      curve.push({ x: mix(0), y: mix(1) });
    }
  }
  const [x, y] = points[points.length - 1];
  curve.push({ x, y });
  return curve;
}

function bezier(a: XY, b: XY, c: XY, d: XY, steps = 26): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    const mix = (k: 0 | 1) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
    return { x: mix(0), y: mix(1) };
  });
}

/** Carry a curve on into a whip: it keeps its direction and winds up ever tighter. */
function whip(curve: Point[], turns: number, side: 1 | -1, size: number): Point[] {
  const end = curve[curve.length - 1];
  const before = curve[curve.length - 3];
  let heading = Math.atan2(end.y - before.y, end.x - before.x);
  let { x, y } = end;
  const steps = 46;
  const result = [...curve];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const radius = size * (1.08 - t) ** 1.25;
    const swing = (turns * TAU) / steps;
    heading += side * swing * Math.min(1, t * 5);
    x += Math.cos(heading) * radius * swing;
    y += Math.sin(heading) * radius * swing;
    result.push({ x, y });
  }
  return result;
}

const mirrored = (curve: readonly Point[]): Point[] => curve.map(({ x, y }) => ({ x: -x, y }));

/** Trace a line whose width swells and thins. `width` gets the place along the line, 0 to 1. */
function traceSwell(ctx: Ctx, curve: readonly Point[], width: (t: number) => number): void {
  const last = curve.length - 1;
  const edge = (side: 1 | -1) =>
    curve.map((p, i) => {
      const a = curve[Math.max(0, i - 1)];
      const b = curve[Math.min(last, i + 1)];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const half = (width(i / last) / 2) * side;
      return { x: p.x - ((b.y - a.y) / length) * half, y: p.y + ((b.x - a.x) / length) * half };
    });
  const outline = [...edge(1), ...edge(-1).reverse()];
  ctx.moveTo(outline[0].x, outline[0].y);
  for (const p of outline) ctx.lineTo(p.x, p.y);
  ctx.closePath();
}

const swelling = (thin: number, thick: number, peak = 0.4) => (t: number) => {
  const u = t < peak ? t / peak : (1 - t) / (1 - peak);
  return thin + (thick - thin) * Math.sin((u * Math.PI) / 2) ** 1.3;
};

interface Inks {
  ink: string;
  paper: string;
  stem: string;
  leaf: string;
  /** Flower tints from the shaded back row to the front row. */
  bloom: readonly [string, string, string];
  heart: string;
  panes: string[];
  water: readonly [string, string];
  border: string;
  halo: string;
}

function fillSwell(ctx: Ctx, curve: readonly Point[], color: string, width: (t: number) => number): void {
  ctx.beginPath();
  traceSwell(ctx, curve, width);
  ctx.fillStyle = color;
  ctx.fill();
}

/** A stem with a dark contour that is heavier on the outside of its curve. */
function drawStem(ctx: Ctx, curve: readonly Point[], colors: Inks, thick: number): void {
  const width = swelling(thick * 0.22, thick, 0.35);
  fillSwell(ctx, curve, colors.ink, (t) => width(t) + thick * (0.3 + 0.45 * Math.sin(t * Math.PI)));
  fillSwell(ctx, curve.slice(0, Math.ceil(curve.length * 0.9)), colors.stem, (t) => width(t) * (1 - t * 0.5));
}

/** Pointed petal from (0, 0) towards `angle`. Its contour is heavier on one side. */
function drawPetal(ctx: Ctx, angle: number, length: number, width: number, bend: number, fill: string, ink: string, line: number, vein?: string): void {
  ctx.save();
  ctx.rotate(angle);
  const shape = (left: number, right: number, reach: number) => {
    const tip = bend * reach;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(reach * 0.22, -left * 1.1, reach * 0.66, -left * 1.25 + tip * 0.35, reach, tip);
    ctx.bezierCurveTo(reach * 0.72, right * 1.15 + tip * 0.5, reach * 0.24, right * 1.15, 0, 0);
    ctx.closePath();
  };
  shape(width + line * 0.7, width + line * 1.5, length + line * 1.8);
  ctx.fillStyle = ink;
  ctx.fill();
  shape(width, width, length);
  ctx.fillStyle = fill;
  ctx.fill();
  if (vein) {
    const rib = spline([[length * 0.2, 0], [length * 0.55, bend * length * 0.18], [length * 0.86, bend * length * 0.72]], 6);
    fillSwell(ctx, rib, vein, swelling(0, line * 1.4, 0.3));
  }
  ctx.restore();
}

/** Water lily from the side, opening upwards (towards -y). */
function drawLily(ctx: Ctx, x: number, y: number, size: number, tilt: number, colors: Inks): void {
  const [back, middle, front] = colors.bloom;
  const { ink } = colors;
  const line = size * 0.026;
  const up = -Math.PI / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  for (const s of [-1, 1]) {
    drawPetal(ctx, up + s * 1.62, size * 0.82, size * 0.11, s * -0.26, colors.leaf, ink, line);
  }
  const row = (angles: readonly number[], length: number, width: number, fill: string, vein?: string) => {
    for (const a of angles) {
      for (const s of a === 0 ? [1] : [-1, 1]) {
        drawPetal(ctx, up + s * a, length * (1 - a * 0.05), width, s * a * 0.12, fill, ink, line, vein);
      }
    }
  };
  row([1.28, 0.86, 0.44, 0], size, size * 0.155, back);
  row([1.42, 1.04, 0.64, 0.22], size * 0.86, size * 0.16, middle, back);
  // Stamens show between the rows.
  for (let i = -3; i <= 3; i++) {
    ctx.save();
    ctx.rotate(i * 0.17);
    ctx.beginPath();
    ctx.ellipse(0, -size * 0.56, size * 0.03, size * 0.1, 0, 0, TAU);
    ctx.fillStyle = colors.heart;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = line * 0.6;
    ctx.stroke();
    ctx.restore();
  }
  row([1.22, 0.78, 0.38], size * 0.64, size * 0.15, front, middle);
  row([0], size * 0.52, size * 0.17, front, middle);
  ctx.beginPath();
  ctx.ellipse(0, size * 0.02, size * 0.17, size * 0.085, 0, 0, TAU);
  ctx.fillStyle = ink;
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, size * 0.015, size * 0.135, size * 0.055, 0, 0, TAU);
  ctx.fillStyle = colors.leaf;
  ctx.fill();
  ctx.restore();
}

function drawBud(ctx: Ctx, x: number, y: number, size: number, heading: number, colors: Inks): void {
  const [back, middle, front] = colors.bloom;
  const line = size * 0.05;
  ctx.save();
  ctx.translate(x, y);
  drawPetal(ctx, heading - 0.26, size * 0.96, size * 0.2, 0.16, back, colors.ink, line);
  drawPetal(ctx, heading + 0.26, size * 0.96, size * 0.2, -0.16, back, colors.ink, line);
  drawPetal(ctx, heading, size, size * 0.19, 0, middle, colors.ink, line, front);
  drawPetal(ctx, heading - 0.6, size * 0.55, size * 0.12, 0.3, colors.leaf, colors.ink, line);
  drawPetal(ctx, heading + 0.6, size * 0.55, size * 0.12, -0.3, colors.leaf, colors.ink, line);
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.13, 0, TAU);
  ctx.fillStyle = colors.ink;
  ctx.fill();
  ctx.restore();
}

/** Floating leaf in perspective with its notch and veins. */
function drawPad(ctx: Ctx, x: number, y: number, size: number, notch: number, colors: Inks): void {
  const flat = 0.36;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, flat);
  const shape = (r: number, dy: number) => {
    ctx.beginPath();
    ctx.moveTo(0, dy);
    ctx.arc(0, dy, r, notch + 0.24, notch + TAU - 0.24);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  shape(size * 1.05, size * 0.12);
  ctx.fillStyle = colors.ink;
  ctx.strokeStyle = colors.ink;
  ctx.lineWidth = size * 0.07;
  ctx.fill();
  ctx.stroke();
  shape(size, 0);
  ctx.fillStyle = colors.leaf;
  ctx.fill();
  for (let i = 1; i < 8; i++) {
    const a = notch + 0.24 + (i / 8) * (TAU - 0.48);
    const rib = [0, 0.25, 0.5, 0.75, 1].map((t): Point => ({ x: Math.cos(a + t * 0.12) * size * 0.86 * t, y: Math.sin(a + t * 0.12) * size * 0.86 * t }));
    fillSwell(ctx, rib, colors.ink, (t) => size * 0.055 * (1 - t) + size * 0.008);
  }
  ctx.restore();
}

function drawWater(ctx: Ctx, w: number, top: number, colors: Inks, phase: number): void {
  const bands = 4;
  const depth = (TALL / 2 - top) / (bands - 0.4);
  for (let i = 0; i < bands; i++) {
    const y = top + i * depth;
    const wave = (x: number) => y + Math.sin(x * (15 - i * 2) + phase + i * 1.9) * depth * 0.2;
    const xs = Array.from({ length: 41 }, (_, k) => (k / 40 - 0.5) * w * 1.04);
    ctx.beginPath();
    ctx.moveTo(xs[0], TALL / 2 + 0.02);
    for (const x of xs) ctx.lineTo(x, wave(x));
    ctx.lineTo(xs[40], TALL / 2 + 0.02);
    ctx.closePath();
    ctx.fillStyle = colors.water[i % 2];
    ctx.fill();
    fillSwell(ctx, xs.map((x) => ({ x, y: wave(x) })), colors.ink, (t) => 0.003 + 0.005 * (0.5 + 0.5 * Math.sin(t * 19 + phase * 3 + i)));
  }
}

/** Glass pane between a stem and its mirror image, closed by a lead line that arches between their shoulders. */
function drawPane(ctx: Ctx, curve: readonly Point[], colors: Inks, color: string): void {
  const top = curve.reduce((best, p, i) => (p.y < curve[best].y ? i : best), 0);
  const { x, y } = curve[top];
  const arch = spline([[x, y], [x * 0.55, y - x * 0.16], [0, y - x * 0.05], [-x * 0.55, y - x * 0.16], [-x, y]], 8);
  const side = curve.slice(0, top + 1);
  ctx.beginPath();
  ctx.moveTo(side[0].x, side[0].y);
  for (const p of [...side, ...arch, ...[...side].reverse().map((q) => ({ x: -q.x, y: q.y }))]) ctx.lineTo(p.x, p.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  fillSwell(ctx, arch, colors.ink, (t) => 0.004 + 0.006 * Math.abs(Math.cos(t * TAU)));
}

interface Settings {
  flow: number;
  bloom: number;
  frame: number;
}

function drawHalo(ctx: Ctx, x: number, y: number, r: number, colors: Inks): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = colors.ink;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y + r * 0.012, r * 0.965, 0, TAU);
  ctx.fillStyle = colors.halo;
  ctx.fill();
}

/** Bud on a short twig that leaves a stem at `from`. */
function drawTwig(ctx: Ctx, from: Point, dx: number, dy: number, size: number, colors: Inks): void {
  const tip: XY = [from.x + dx, from.y + dy];
  drawStem(ctx, spline([[from.x, from.y], [from.x + dx * 1.1, from.y + dy * 0.45], tip], 10), colors, size * 0.15);
  drawBud(ctx, tip[0], tip[1], size, -Math.PI / 2 + Math.sign(dx) * 0.22, colors);
}

/** The wide panel, mirrored: a fan of stems around one large lily, or around three. */
function drawFan(ctx: Ctx, colors: Inks, { flow, bloom }: Settings, rolls: readonly number[], kind: 'single' | 'trio' | 'low'): void {
  const [, sway, lift, padRoll, phase] = rolls;
  const root = 0.44;
  const swing = 0.55 + flow * 0.45;
  const fan = {
    single: [
      { wide: 0.375, high: -0.33, back: 0.17, turns: 0.95 },
      { wide: 0.3, high: -0.15, back: 0.19, turns: 0.8 },
      { wide: 0.2, high: 0.1, back: 0.105, turns: 0.75 },
    ],
    trio: [
      { wide: 0.325, high: 0.06, back: 0.24, turns: 0.35 },
      { wide: 0.27, high: -0.32, back: 0.12, turns: 1 },
      { wide: 0.16, high: 0.15, back: 0.07, turns: 0.8 },
    ],
    low: [
      { wide: 0.38, high: -0.3, back: 0.2, turns: 1 },
      { wide: 0.3, high: -0.12, back: 0.17, turns: 0.9 },
      { wide: 0.19, high: -0.3, back: 0.075, turns: 0.85 },
    ],
  }[kind];
  const stems = fan.map(({ wide, high, back, turns }, i) => {
    const reach = wide * (0.95 + sway * 0.07);
    const top = high - lift * 0.03;
    const tall = root - top;
    const shoulder = root - tall * 0.64;
    const curve = [
      ...bezier([0.006 + i * 0.004, root], [0.02 + 0.05 * swing, root - tall * 0.3], [reach, root - tall * 0.24], [reach, shoulder]),
      ...bezier([reach, shoulder], [reach, top - tall * 0.03], [back + 0.035, top - 0.05 * swing], [back, top + 0.055]).slice(1),
    ];
    return { curve, coiled: whip(curve, turns * (0.1 + flow * 1.3), -1, 0.036 + 0.026 * flow) };
  });

  drawHalo(ctx, 0, kind === 'trio' ? -0.02 : -0.07, 0.395, colors);
  const panes = [...stems].sort((a, b) => Math.min(...a.curve.map((p) => p.y)) - Math.min(...b.curve.map((p) => p.y)));
  panes.forEach(({ curve }, i) => drawPane(ctx, curve, colors, colors.panes[i % colors.panes.length]));
  drawWater(ctx, HERO, 0.31, colors, phase * TAU);
  for (const s of [-1, 1]) {
    drawPad(ctx, s * 0.31, 0.37, 0.09 + padRoll * 0.02, s > 0 ? -0.9 : Math.PI + 0.9, colors);
    drawPad(ctx, s * 0.15, 0.42, 0.07, s > 0 ? -2.2 : Math.PI + 2.2, colors);
  }

  const flowerY = { single: 0.03, trio: -0.07, low: 0.25 }[kind];
  if (kind !== 'low') drawStem(ctx, spline([[0, root], [0.012, 0.32], [-0.01, 0.18], [0, flowerY]]), colors, 0.024);
  const shoulder = stems[1].curve[Math.floor(stems[1].curve.length * 0.5)];
  for (const s of [-1, 1]) {
    if (kind !== 'trio') drawTwig(ctx, { x: shoulder.x * s, y: shoulder.y }, 0.008 * s, -0.085, 0.08 * bloom, colors);
  }
  stems.forEach(({ coiled }, i) => {
    for (const curve of [coiled, mirrored(coiled)]) drawStem(ctx, curve, colors, 0.026 - i * 0.004);
  });
  if (kind === 'trio') {
    const { x, y } = stems[0].curve[Math.floor(stems[0].curve.length * 0.6)];
    for (const s of [-1, 1]) drawLily(ctx, x * s, y + 0.02, 0.12 * bloom, s * 0.2, colors);
  }
  if (kind === 'low') {
    drawStem(ctx, spline([[0, 0.08], [0.008, -0.06], [0, -0.13]]), colors, 0.015);
    drawBud(ctx, 0, -0.12, 0.13 * bloom, -Math.PI / 2, colors);
  }
  drawLily(ctx, 0, flowerY, { single: 0.24, trio: 0.21, low: 0.29 }[kind] * bloom, 0, colors);
}

/** The wide panel, lopsided: one stem sweeps right across it in an S and throws off whips. */
function drawSweep(ctx: Ctx, colors: Inks, { flow, bloom }: Settings, rolls: readonly number[]): void {
  const [, sway, lift, padRoll, phase] = rolls;
  const side = sway < 0.5 ? -1 : 1;
  const at = (points: readonly XY[]) => spline(points.map(([x, y]): XY => [x * side, y]));
  const turn = side as 1 | -1;
  const swing = 0.6 + flow * 0.4;
  const main = at([[-0.1, 0.46], [-0.27 * swing, 0.3], [-0.29 * swing, 0.13], [-0.06, 0.0], [0.17 * swing, -0.06], [0.17, -0.13]]);
  const long = at([[-0.08, 0.46], [0.08, 0.32], [0.3, 0.2], [0.36, 0.02], [0.35, -0.2], [0.2, -0.33], [0.02, -0.33], [-0.08, -0.26 - lift * 0.02]]);
  const left = at([[-0.12, 0.46], [-0.3, 0.33], [-0.375, 0.14], [-0.36, -0.06], [-0.25, -0.17]]);
  const small = at([[-0.06, 0.46], [0.06, 0.37], [0.17, 0.3], [0.2, 0.19]]);

  drawHalo(ctx, 0.09 * side, -0.1, 0.31, colors);
  const pane = (edge: readonly Point[], back: readonly Point[], color: string) => {
    ctx.beginPath();
    ctx.moveTo(edge[0].x, edge[0].y);
    for (const p of [...edge, ...[...back].reverse()]) ctx.lineTo(p.x, p.y);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  pane(long.slice(0, Math.floor(long.length * 0.72)), main, colors.panes[0]);
  const meet = Math.floor(main.length * 0.58);
  const lead = at([[-0.29, -0.15], [-0.2, -0.17], [-0.12, -0.09], [main[meet].x * side, main[meet].y]]);
  pane([...left.slice(0, Math.floor(left.length * 0.93)), ...lead], main.slice(0, meet), colors.panes[2]);
  fillSwell(ctx, lead, colors.ink, () => 0.008);
  drawWater(ctx, HERO, 0.32, colors, phase * TAU);
  drawPad(ctx, 0.27 * side, 0.4, 0.11, side > 0 ? -0.9 : Math.PI + 0.9, colors);
  drawPad(ctx, -0.32 * side, 0.41, 0.075 + padRoll * 0.02, side > 0 ? -2.2 : Math.PI + 2.2, colors);

  const twigAt = main[Math.floor(main.length * 0.45)];
  drawTwig(ctx, twigAt, 0.06 * side, -0.1, 0.09 * bloom, colors);
  drawTwig(ctx, long[Math.floor(long.length * 0.4)], -0.07 * side, -0.07, 0.08 * bloom, colors);
  drawStem(ctx, whip(long, 1.05 * (0.1 + flow * 1.3), -turn as 1 | -1, 0.04 + 0.03 * flow), colors, 0.026);
  drawStem(ctx, whip(left, 1 * (0.1 + flow * 1.3), turn, 0.036 + 0.026 * flow), colors, 0.022);
  drawStem(ctx, whip(small, 0.9 * (0.1 + flow * 1.3), -turn as 1 | -1, 0.03 + 0.02 * flow), colors, 0.016);
  drawStem(ctx, main, colors, 0.028);
  drawLily(ctx, 0.17 * side, -0.11, 0.225 * bloom, side * 0.1, colors);
}

/** The narrow panel: one long stem that swings from side to side up to a single flower. */
function drawSide(ctx: Ctx, colors: Inks, { flow, bloom }: Settings, rolls: readonly number[]): void {
  const [layout, sway, lift, , phase] = rolls;
  const side = sway < 0.5 ? -1 : 1;
  const way = side as 1 | -1;
  const swing = (0.06 + 0.06 * flow) * side;
  const top = -0.18 - lift * 0.04;
  const headX = -swing * 0.12;
  const main = spline([[0.02 * side, 0.46], [swing * 1.1, 0.28], [swing * 0.9, 0.12], [-swing * 0.75, -0.03], [headX, top]]);
  // The stem parts the ground into two panes.
  ctx.beginPath();
  ctx.moveTo(-SIDE * side, TALL / 2);
  for (const p of main) ctx.lineTo(p.x, p.y);
  ctx.lineTo(headX, -TALL / 2);
  ctx.lineTo(-SIDE * side, -TALL / 2);
  ctx.closePath();
  ctx.fillStyle = colors.panes[1];
  ctx.fill();
  fillSwell(ctx, spline([[headX, -TALL / 2], [headX, top - 0.12]]), colors.ink, () => 0.007);
  drawHalo(ctx, headX, top - 0.045, 0.158, colors);
  drawWater(ctx, SIDE, 0.33, colors, phase * TAU);

  const coil = (points: readonly XY[], turns: number, turn: 1 | -1, size: number, thick: number) =>
    drawStem(ctx, whip(spline(points), turns * (0.1 + flow * 1.3), turn, size), colors, thick);
  coil([[0.02 * side, 0.45], [-0.06 * side, 0.36], [-0.135 * side, 0.2], [-0.12 * side, 0.09]], 0.95, way, 0.034 + 0.014 * flow, 0.017);
  coil([[swing * 0.98, 0.2], [swing + 0.03 * side, 0.08], [swing + 0.035 * side, 0.0]], 0.9, -way as 1 | -1, 0.028 + 0.012 * flow, 0.015);
  drawPad(ctx, -0.09 * side, 0.41, 0.08, side > 0 ? -0.7 : Math.PI + 0.7, colors);
  const budded = layout >= 0.3;
  if (budded) drawTwig(ctx, main[Math.floor(main.length * 0.6)], -0.035 * side, -0.08, 0.07 * bloom, colors);
  drawStem(ctx, main, colors, 0.024);
  if (layout < 0.65) drawLily(ctx, headX, top + 0.02, 0.145 * bloom, side * -0.1, colors);
  else drawBud(ctx, headX, top + 0.02, 0.17 * bloom, -Math.PI / 2 - side * 0.08, colors);
}

/** Arched frame with whiplash corners. Everything outside the arch is covered. */
function drawFrame(ctx: Ctx, w: number, colors: Inks, strength: number): void {
  const border = 0.006 + strength * 0.036;
  const line = 0.004 + strength * 0.005;
  const x = w / 2 - border;
  const top = -TALL / 2 + border;
  const bottom = TALL / 2 - border;
  const drop = (0.05 + strength * 0.2) * (w === HERO ? 1 : 0.8);
  const opening = (inset: number) => {
    const ix = x - inset;
    ctx.moveTo(-ix, bottom - inset);
    ctx.lineTo(-ix, top + drop);
    ctx.bezierCurveTo(-ix, top + drop * 0.45, -ix * 0.86, top + drop * 0.62, -ix * 0.7, top + drop * 0.3);
    ctx.bezierCurveTo(-ix * 0.55, top + inset, -ix * 0.25, top + inset, 0, top + inset);
    ctx.bezierCurveTo(ix * 0.25, top + inset, ix * 0.55, top + inset, ix * 0.7, top + drop * 0.3);
    ctx.bezierCurveTo(ix * 0.86, top + drop * 0.62, ix, top + drop * 0.45, ix, top + drop);
    ctx.lineTo(ix, bottom - inset);
    ctx.closePath();
  };
  const outer = () => ctx.rect(-w / 2, -TALL / 2, w, TALL);
  ctx.beginPath();
  outer();
  opening(line * 1.6);
  ctx.fillStyle = colors.ink;
  ctx.fill('evenodd');
  ctx.beginPath();
  ctx.rect(-w / 2 + line, -TALL / 2 + line, w - line * 2, TALL - line * 2);
  opening(0);
  ctx.fillStyle = colors.border;
  ctx.fill('evenodd');
  for (const s of [-1, 1]) {
    const corner = whip(
      spline([[s * (x - 0.004), top + drop * 0.95], [s * (x - 0.002), top + drop * 0.55], [s * (x - drop * 0.12), top + drop * 0.2]], 8),
      0.95,
      s > 0 ? -1 : 1,
      drop * 0.24,
    );
    fillSwell(ctx, corner, colors.ink, swelling(line * 0.3, line * 2.2, 0.5));
  }
}

// scheme-mode: semantic — darkest colour for the contours, fgColors muted towards bg for the panes
export const nouveauWhiplashLilies: PatternGenerator = {
  name: 'nouveau-whiplash-lilies',
  displayName: 'Nouveau Whiplash Lilies',
  description:
    'Art Nouveau panels around 1900: water lilies and buds on long stems that spread, whip back and curl, with swelling dark contours around muted panes like leaded glass, in arched frames.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const settings: Settings = {
      flow: getParam(options, paramDefs, 'stemFlow'),
      bloom: getParam(options, paramDefs, 'bloomSize'),
      frame: getParam(options, paramDefs, 'frame'),
    };
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.min(width, height) / granularity;
    const places = forkPlaces(rand);
    const darkness = (color: string) => contrastRatio(color, '#ffffff');
    const inkOnPaper = fgColors.reduce((best, color) => (darkness(color) > darkness(best) ? color : best));
    const night = darkness(bg) > darkness(inkOnPaper);
    const ink = night ? bg : inkOnPaper;
    const colors = withoutColor([...new Set(fgColors)], ink);
    /** 0 keeps the colour, 1 is fully faded into the paper. */
    const fade = (color: string, amount: number) => lerpColor(color, bg, night ? amount * 0.72 : amount);

    const inksFor = (random: Rand): Inks => {
      const [bloomRoll, haloRoll, paneRoll, borderRoll] = Array.from({ length: 4 }, random);
      const green = nearestHue(colors, 135);
      const blue = nearestHue(colors, 205);
      const warm = colors.filter((color) => color !== green && color !== blue);
      const petals = warm.length > 0 ? warm : colors;
      const bloom = petals[Math.floor(bloomRoll * petals.length)];
      const others = colors.filter((color) => color !== bloom);
      const pick = (roll: number, skip = 0) => (others.length > 0 ? others[(Math.floor(roll * others.length) + skip) % others.length] : bloom);
      return {
        ink,
        paper: bg,
        stem: fade(green, 0.12),
        leaf: fade(green, 0.3),
        bloom: night ? [fade(bloom, 0.5), fade(bloom, 0.25), bloom] : [fade(bloom, 0.12), fade(bloom, 0.45), fade(bloom, 0.8)],
        heart: pick(haloRoll, 1),
        halo: fade(pick(haloRoll), 0.62),
        panes: [fade(pick(paneRoll), 0.5), fade(pick(paneRoll, 1), 0.7), fade(pick(paneRoll, 2), 0.42)],
        water: [fade(blue, 0.45), fade(blue, 0.66)],
        border: fade(pick(borderRoll), 0.2),
      };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const period = HERO + SIDE + GUTTER * 2;
    const rows = Math.ceil(reachY / (TALL + GUTTER)) + 1;
    const cols = Math.ceil(reachX / period) + 1;
    for (let row = -rows; row <= rows; row++) {
      const y = row * (TALL + GUTTER);
      if (Math.abs(y) > reachY + TALL / 2) continue;
      for (let col = -cols; col <= cols; col++) {
        for (const part of [0, 1]) {
          const w = part === 0 ? HERO : SIDE;
          const x = (col + part * 0.5 + (row % 2 === 0 ? 0 : 0.5)) * period;
          const random = places(col, row, part);
          const colorsHere = inksFor(random);
          const rolls = Array.from({ length: 5 }, random);
          if (Math.abs(x) > reachX + w / 2) continue;
          ctx.save();
          ctx.translate(x, y);
          ctx.beginPath();
          ctx.rect(-w / 2, -TALL / 2, w, TALL);
          ctx.clip();
          ctx.fillStyle = fade(colorsHere.panes[1], 0.4);
          ctx.fillRect(-w / 2, -TALL / 2, w, TALL);
          const [layout] = rolls;
          if (part === 1) drawSide(ctx, colorsHere, settings, rolls);
          else if (layout < 0.3) drawSweep(ctx, colorsHere, settings, rolls);
          else drawFan(ctx, colorsHere, settings, rolls, layout < 0.55 ? 'single' : layout < 0.78 ? 'trio' : 'low');
          drawFrame(ctx, w, colorsHere, settings.frame);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
