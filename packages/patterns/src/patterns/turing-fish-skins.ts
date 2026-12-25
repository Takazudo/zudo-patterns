import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'skinScale', label: 'Skin Pattern Scale', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'skinMix', label: 'Skin Mix', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

// ── Skins ───────────────────────────────────────────────────────────────────

/** `run` smooths along the body or across it, which turns a maze into stripes. `bias` runs from the back to the belly. */
interface Skin {
  run: readonly [along: number, across: number];
  bias: readonly [back: number, belly: number];
}

const SKINS: readonly Skin[] = [
  { run: [0, 0], bias: [0, 0] }, // maze
  { run: [0, 0], bias: [-0.17, -0.17] }, // spots
  { run: [3, 0], bias: [0, -0.03] }, // stripes along the body
  { run: [0, 0], bias: [0.17, 0.15] }, // net
  { run: [0, 3], bias: [0, 0] }, // bands around the body
  { run: [0, 0], bias: [0.08, -0.24] }, // maze on the back, spots on the belly
  { run: [2, 0], bias: [-0.02, -0.22] }, // stripes that break up into dots
];

function boxBlur(from: Float32Array, to: Float32Array, cols: number, rows: number, radius: number, along: boolean) {
  const [lines, length, step, hop] = along ? [rows, cols, 1, cols] : [cols, rows, cols, 1];
  const share = 1 / (radius * 2 + 1);
  for (let k = 0; k < lines; k++) {
    const start = k * hop;
    const at = (i: number) => from[start + clamp(i, 0, length - 1) * step];
    let sum = 0;
    for (let i = -radius; i <= radius; i++) sum += at(i);
    for (let i = 0; i < length; i++) {
      to[start + i * step] = sum * share;
      sum += at(i + radius + 1) - at(i - radius);
    }
  }
}

/**
 * The way Turing explained animal coats: colour spreads to its near neighbours
 * and is held back a little farther away. Repeated on random noise, that grows
 * mazes, spots, nets and stripes. One wave takes about nine cells.
 */
function growSkin(rand: Rand, cols: number, rows: number, { run, bias }: Skin): Float32Array {
  let field = Float32Array.from({ length: cols * rows }, () => rand() * 2 - 1);
  let spare = new Float32Array(field.length);
  const blur = (source: Float32Array, radius: number) => {
    const [half, out] = [new Float32Array(source.length), new Float32Array(source.length)];
    boxBlur(source, half, cols, rows, radius, true);
    boxBlur(half, out, cols, rows, radius, false);
    return out;
  };
  for (let round = 0; round < 14; round++) {
    const near = blur(blur(field, 1), 1);
    const wide = blur(blur(field, 2), 2);
    for (let i = 0; i < field.length; i++) {
      const lean = mix(bias[0], bias[1], Math.floor(i / cols) / (rows - 1));
      near[i] = clamp((near[i] - wide[i]) * 5 + lean, -1, 1);
    }
    spare = near;
    for (const [radius, along] of [[run[0], true], [run[1], false]] as const) {
      if (radius === 0) continue;
      const smooth = new Float32Array(field.length);
      boxBlur(spare, smooth, cols, rows, radius, along);
      spare = smooth;
    }
    field = spare;
  }
  return blur(field, 1);
}

/** Closed outlines around everything above `level`, in cells. The rim of the field counts as below. */
function outlines(field: Float32Array, cols: number, rows: number, level: number): Dot[][] {
  const value = (x: number, y: number) =>
    x <= 0 || y <= 0 || x >= cols - 1 || y >= rows - 1 ? -1 : field[y * cols + x] - level;
  // Each cut edge of the grid leads to the next one, with the inside on the right.
  const next = new Map<number, number>();
  const id = (x: number, y: number, upright: 0 | 1) => (y * cols + x) * 2 + upright;
  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols - 1; x++) {
      const inside = [value(x, y) > 0, value(x + 1, y) > 0, value(x + 1, y + 1) > 0, value(x, y + 1) > 0];
      const edges = [id(x, y, 0), id(x + 1, y, 1), id(x, y + 1, 0), id(x, y, 1)];
      const enter: number[] = [];
      const leave: number[] = [];
      for (let k = 0; k < 4; k++) {
        const [here, there] = [inside[k], inside[(k + 1) % 4]];
        if (here && !there) enter.push(k);
        if (!here && there) leave.push(k);
      }
      for (const k of enter) {
        // With two pieces in one cell, each piece keeps to its own corner.
        const to = leave.length === 1 ? leave[0] : leave.find((other) => other === (k + 3) % 4);
        if (to !== undefined) next.set(edges[k], edges[to]);
      }
    }
  }
  const point = (edge: number): Dot => {
    const upright = edge & 1;
    const at = edge >> 1;
    const [x, y] = [at % cols, Math.floor(at / cols)];
    const [p, q] = [value(x, y), upright ? value(x, y + 1) : value(x + 1, y)];
    const t = clamp(p / (p - q), 0.02, 0.98);
    return upright ? [x, y + t] : [x + t, y];
  };
  const loops: Dot[][] = [];
  while (next.size > 0) {
    const loop: Dot[] = [];
    let [edge] = next.keys();
    for (let to = next.get(edge); to !== undefined; to = next.get(edge)) {
      next.delete(edge);
      loop.push(point(edge));
      edge = to;
    }
    if (loop.length > 4) loops.push(loop);
  }
  return loops;
}

// ── Bodies ──────────────────────────────────────────────────────────────────

const KNOTS = [0, 0.03, 0.1, 0.22, 0.38, 0.55, 0.72, 0.87, 1] as const;

interface Fin {
  from: number;
  to: number;
  /** Heights from front to back. */
  rise: readonly number[];
  lean: number;
  spiny?: boolean;
}

/** All lengths are shares of the body length. The fish looks to the left. */
interface Body {
  back: readonly number[];
  belly: readonly number[];
  dorsal: readonly Fin[];
  anal: readonly Fin[];
  tail: { size: number; spread: number; shape: 'fan' | 'crescent' | 'square' | 'lyre' };
  eye: readonly [u: number, v: number, r: number];
  lips: number;
  gill: number;
  pectoral: number;
  pelvic: number;
  /** Share of a slot that this body fills, so tall fish do not touch their neighbours. */
  fit: number;
  mask?: boolean;
}

const BODIES: readonly Body[] = [
  // Puffer
  {
    back: [0.03, 0.1, 0.18, 0.26, 0.3, 0.27, 0.19, 0.1, 0.07], belly: [0.03, 0.08, 0.17, 0.29, 0.35, 0.31, 0.2, 0.1, 0.07],
    dorsal: [{ from: 0.7, to: 0.84, rise: [0.1, 0.17, 0.13], lean: 0.9 }], anal: [{ from: 0.72, to: 0.84, rise: [0.09, 0.15, 0.11], lean: 0.9 }],
    tail: { size: 0.24, spread: 0.15, shape: 'fan' }, eye: [0.17, 0.27, 0.07], lips: 0.035, gill: 0.33, pectoral: 0.2, pelvic: 0, fit: 0.86,
  },
  // Emperor angelfish
  {
    back: [0.03, 0.08, 0.17, 0.28, 0.35, 0.35, 0.27, 0.13, 0.08], belly: [0.03, 0.06, 0.14, 0.26, 0.34, 0.35, 0.27, 0.13, 0.08],
    dorsal: [{ from: 0.28, to: 0.93, rise: [0.03, 0.06, 0.09, 0.14, 0.26, 0.1], lean: 0.9 }],
    anal: [{ from: 0.42, to: 0.93, rise: [0.03, 0.07, 0.12, 0.24, 0.1], lean: 0.9 }],
    tail: { size: 0.25, spread: 0.16, shape: 'fan' }, eye: [0.15, 0.36, 0.045], lips: 0.026, gill: 0.28, pectoral: 0.19, pelvic: 0.2, fit: 0.8, mask: true,
  },
  // Surgeonfish
  {
    back: [0.03, 0.09, 0.17, 0.24, 0.27, 0.25, 0.18, 0.08, 0.045], belly: [0.03, 0.06, 0.12, 0.19, 0.23, 0.22, 0.16, 0.08, 0.045],
    dorsal: [{ from: 0.2, to: 0.93, rise: [0.04, 0.08, 0.09, 0.09, 0.1, 0.07], lean: 0.6 }],
    anal: [{ from: 0.4, to: 0.93, rise: [0.04, 0.08, 0.085, 0.09, 0.06], lean: 0.6 }],
    tail: { size: 0.3, spread: 0.24, shape: 'crescent' }, eye: [0.13, 0.3, 0.042], lips: 0.022, gill: 0.24, pectoral: 0.2, pelvic: 0.1, fit: 0.97,
  },
  // Wrasse
  {
    back: [0.03, 0.06, 0.1, 0.135, 0.15, 0.145, 0.12, 0.09, 0.075], belly: [0.025, 0.05, 0.09, 0.125, 0.145, 0.14, 0.115, 0.085, 0.075],
    dorsal: [{ from: 0.24, to: 0.9, rise: [0.04, 0.07, 0.075, 0.075, 0.08, 0.05], lean: 0.6 }],
    anal: [{ from: 0.52, to: 0.9, rise: [0.04, 0.065, 0.07, 0.045], lean: 0.6 }],
    tail: { size: 0.2, spread: 0.13, shape: 'square' }, eye: [0.11, 0.33, 0.032], lips: 0.024, gill: 0.22, pectoral: 0.17, pelvic: 0.1, fit: 1.08,
  },
  // Grouper
  {
    back: [0.04, 0.08, 0.13, 0.19, 0.225, 0.21, 0.16, 0.1, 0.085], belly: [0.05, 0.1, 0.145, 0.185, 0.21, 0.19, 0.14, 0.095, 0.085],
    dorsal: [
      { from: 0.26, to: 0.6, rise: [0.06, 0.12, 0.13, 0.12, 0.1, 0.08], lean: 0.5, spiny: true },
      { from: 0.61, to: 0.87, rise: [0.09, 0.13, 0.14, 0.08], lean: 0.7 },
    ],
    anal: [{ from: 0.62, to: 0.84, rise: [0.07, 0.13, 0.12, 0.07], lean: 0.8 }],
    tail: { size: 0.24, spread: 0.17, shape: 'fan' }, eye: [0.14, 0.27, 0.04], lips: 0.05, gill: 0.3, pectoral: 0.22, pelvic: 0.15, fit: 1,
  },
  // Boxfish
  {
    back: [0.06, 0.14, 0.2, 0.235, 0.24, 0.235, 0.215, 0.12, 0.05], belly: [0.07, 0.12, 0.18, 0.22, 0.23, 0.225, 0.205, 0.12, 0.05],
    dorsal: [{ from: 0.74, to: 0.85, rise: [0.1, 0.17, 0.12], lean: 0.9 }], anal: [{ from: 0.75, to: 0.85, rise: [0.09, 0.15, 0.1], lean: 0.9 }],
    tail: { size: 0.3, spread: 0.13, shape: 'fan' }, eye: [0.17, 0.3, 0.055], lips: 0.04, gill: 0.3, pectoral: 0.17, pelvic: 0, fit: 0.93,
  },
  // Triggerfish
  {
    back: [0.03, 0.065, 0.13, 0.215, 0.27, 0.24, 0.15, 0.075, 0.055], belly: [0.03, 0.07, 0.15, 0.24, 0.3, 0.25, 0.15, 0.075, 0.055],
    dorsal: [
      { from: 0.36, to: 0.5, rise: [0.15, 0.1, 0.04], lean: 0.5, spiny: true },
      { from: 0.58, to: 0.89, rise: [0.12, 0.18, 0.14, 0.07], lean: 0.8 },
    ],
    anal: [{ from: 0.56, to: 0.89, rise: [0.1, 0.18, 0.14, 0.07], lean: 0.8 }],
    tail: { size: 0.28, spread: 0.19, shape: 'lyre' }, eye: [0.27, 0.2, 0.036], lips: 0.034, gill: 0.34, pectoral: 0.13, pelvic: 0, fit: 0.9,
  },
  // Butterflyfish
  {
    back: [0.022, 0.034, 0.075, 0.2, 0.3, 0.32, 0.25, 0.12, 0.06], belly: [0.022, 0.032, 0.065, 0.17, 0.27, 0.3, 0.25, 0.12, 0.06],
    dorsal: [{ from: 0.28, to: 0.93, rise: [0.05, 0.1, 0.12, 0.12, 0.14, 0.07], lean: 0.5, spiny: true }],
    anal: [{ from: 0.45, to: 0.93, rise: [0.05, 0.11, 0.13, 0.07], lean: 0.6 }],
    tail: { size: 0.2, spread: 0.13, shape: 'square' }, eye: [0.19, 0.34, 0.04], lips: 0.018, gill: 0.28, pectoral: 0.17, pelvic: 0.13, fit: 0.88, mask: true,
  },
];

/** Smooth curve through the heights at the knots. */
function profile(heights: readonly number[], u: number): number {
  const at = clamp(u, 0, 1);
  let i = 0;
  while (i < KNOTS.length - 2 && KNOTS[i + 1] < at) i++;
  const slope = (k: number) => {
    const [p, q] = [Math.max(0, k - 1), Math.min(KNOTS.length - 1, k + 1)];
    return (heights[q] - heights[p]) / (KNOTS[q] - KNOTS[p]);
  };
  const span = KNOTS[i + 1] - KNOTS[i];
  const t = (at - KNOTS[i]) / span;
  const [t2, t3] = [t * t, t * t * t];
  return (
    heights[i] * (2 * t3 - 3 * t2 + 1) + heights[i + 1] * (3 * t2 - 2 * t3) +
    slope(i) * span * (t3 - 2 * t2 + t) + slope(i + 1) * span * (t3 - t2)
  );
}

interface Coat {
  base: string;
  mark: string;
  core: string | null;
  fin: string;
  trim: string;
  iris: string;
}

interface Colors {
  ink: string;
  pale: string;
  line: string;
}

/** A see-through fan between a line of roots and a line of tips, with one ray to each tip. */
function drawFin(ctx: Ctx, roots: readonly Dot[], tips: readonly Dot[], { fin, trim }: Coat, { line }: Colors, size: number, spiny = false) {
  const count = tips.length;
  const trace = (share: number) => {
    const edge = tips.map(([x, y], i): Dot => [mix(roots[i][0], x, share), mix(roots[i][1], y, share)]);
    ctx.beginPath();
    ctx.moveTo(...roots[0]);
    ctx.lineTo(...edge[0]);
    for (let i = 1; i < count; i++) {
      const [p, q] = [edge[i - 1], edge[i]];
      const [mx, my] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      const [rx, ry] = [(roots[i - 1][0] + roots[i][0]) / 2, (roots[i - 1][1] + roots[i][1]) / 2];
      const pull = spiny ? 0.72 : 1.05;
      ctx.quadraticCurveTo(mix(rx, mx, pull), mix(ry, my, pull), ...q);
    }
    for (let i = count - 1; i >= 0; i--) ctx.lineTo(...roots[i]);
    ctx.closePath();
  };
  trace(1);
  ctx.fillStyle = trim;
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineWidth = size * 0.011;
  ctx.lineJoin = 'round';
  ctx.stroke();
  trace(0.78);
  ctx.fillStyle = fin;
  ctx.fill();
  if (size < 70) return;
  ctx.strokeStyle = withAlpha(line, 0.5);
  ctx.lineWidth = size * 0.006;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    ctx.moveTo(...roots[i]);
    ctx.lineTo(mix(roots[i][0], tips[i][0], 0.95), mix(roots[i][1], tips[i][1], 0.95));
  }
  ctx.stroke();
}

/** Draws a fish around the origin. `size` is the length of its body in pixels. */
function drawFish(ctx: Ctx, body: Body, loops: { mark: Dot[][]; core: Dot[][]; cols: number; rows: number }, coat: Coat, colors: Colors, size: number, bend: number, phase: number) {
  const { ink, pale, line } = colors;
  const sway = (u: number) => bend * Math.sin(u * 4.2 + phase) * (0.3 + 0.7 * u);
  const at = (u: number, v: number): Dot => [
    (u - 0.55) * size,
    (sway(u) + mix(-profile(body.back, u), profile(body.belly, u), v)) * size,
  ];
  const fold = (fin: Fin, v: 0 | 1) => {
    const rays = Math.max(4, Math.round((fin.to - fin.from) * 26));
    const roots: Dot[] = [];
    const tips: Dot[] = [];
    for (let i = 0; i <= rays; i++) {
      const t = i / rays;
      const place = t * (fin.rise.length - 1);
      const k = Math.min(fin.rise.length - 2, Math.floor(place));
      const smooth = (place - k) ** 2 * (3 - 2 * (place - k));
      const rise = mix(fin.rise[k], fin.rise[k + 1], smooth) * size;
      const u = mix(fin.from, fin.to, t);
      const [x, y] = at(u, v === 0 ? 0.03 : 0.97);
      roots.push([x, y]);
      tips.push([x + rise * fin.lean, y + (v === 0 ? -rise : rise)]);
    }
    drawFin(ctx, roots, tips, coat, colors, size, fin.spiny);
  };

  // Tail
  const { size: long, spread, shape } = body.tail;
  const [tailRoots, tailTips]: [Dot[], Dot[]] = [[], []];
  const drift = (sway(1) - sway(0.9)) * 2.2;
  for (let i = 0; i <= 8; i++) {
    const t = (i / 8) * 2 - 1;
    const reach = {
      fan: Math.sqrt(1 - t * t * 0.42),
      crescent: 0.42 + 0.62 * Math.abs(t) ** 1.7,
      square: 0.92 + 0.08 * Math.abs(t),
      lyre: 0.62 + 0.5 * Math.abs(t) ** 5 + 0.1 * (1 - t * t),
    }[shape];
    const [x, y] = at(0.985, (t + 1) / 2);
    tailRoots.push([x, y]);
    tailTips.push([x + long * reach * size, y + (t * spread * (shape === 'fan' ? 1.05 : 1.2) + drift * reach) * size]);
  }
  drawFin(ctx, tailRoots, tailTips, coat, colors, size);
  for (const fin of body.dorsal) fold(fin, 0);
  for (const fin of body.anal) fold(fin, 1);
  if (body.pelvic > 0) {
    const root = at(0.36, 0.94);
    const fan = [0.35, 0.6, 0.85, 1.1].map((a, i): Dot => [root[0] + Math.cos(a) * body.pelvic * size * (1 - i * 0.12), root[1] + Math.sin(a) * body.pelvic * size * (1 - i * 0.08)]);
    drawFin(ctx, fan.map((_, i): Dot => [root[0] + (3 - i) * size * 0.012, root[1]]), fan, coat, colors, size);
  }

  // Body with its skin
  const steps = Math.max(14, Math.min(48, Math.round(size / 7)));
  const outline: Dot[] = [];
  for (let i = 0; i <= steps; i++) outline.push(at((i / steps) ** 1.5, 0));
  for (let i = steps; i >= 0; i--) outline.push(at((i / steps) ** 1.5, 1));
  const traceBody = () => {
    ctx.beginPath();
    outline.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath();
  };
  const [top, low] = [-Math.max(...body.back) * size, Math.max(...body.belly) * size];
  traceBody();
  ctx.save();
  const skin = ctx.createLinearGradient(0, top, 0, low);
  skin.addColorStop(0, lerpColor(coat.base, coat.mark, 0.16));
  skin.addColorStop(0.45, coat.base);
  skin.addColorStop(1, lerpColor(coat.base, pale, 0.45));
  ctx.fillStyle = skin;
  ctx.fill();
  ctx.clip();
  const { cols, rows } = loops;
  // The marks sit closer together at the head and stretch towards the tail.
  const onBody = ([x, y]: Dot) => at(-0.015 + 1.03 * (x / (cols - 1)) ** 1.35, -0.06 + (1.12 * y) / (rows - 1));
  for (const [color, list] of [[coat.mark, loops.mark], [coat.core, loops.core]] as const) {
    if (!color) continue;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const loop of list) {
      const dots = loop.map(onBody);
      const last = dots[dots.length - 1];
      ctx.moveTo((last[0] + dots[0][0]) / 2, (last[1] + dots[0][1]) / 2);
      dots.forEach((dot, i) => {
        const to = dots[(i + 1) % dots.length];
        ctx.quadraticCurveTo(...dot, (dot[0] + to[0]) / 2, (dot[1] + to[1]) / 2);
      });
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
  // Roundness: light on the back, shade under the belly.
  const round = ctx.createLinearGradient(0, top, 0, low);
  round.addColorStop(0, withAlpha(ink, 0.16));
  round.addColorStop(0.14, withAlpha(pale, 0.2));
  round.addColorStop(0.36, withAlpha(pale, 0));
  round.addColorStop(0.68, withAlpha(ink, 0));
  round.addColorStop(1, withAlpha(ink, 0.3));
  ctx.fillStyle = round;
  ctx.fillRect(-size * 0.6, top * 1.3, size * 1.1, (low - top) * 1.3);

  const [eu, ev, er] = body.eye;
  const eye = at(eu, ev);
  if (body.mask) {
    ctx.strokeStyle = coat.trim;
    ctx.lineWidth = er * size * 2.7;
    ctx.beginPath();
    ctx.moveTo(eye[0] + size * 0.05, eye[1] - size * 0.3);
    ctx.quadraticCurveTo(eye[0] - size * 0.03, eye[1], eye[0] + size * 0.07, eye[1] + size * 0.4);
    ctx.stroke();
  }
  // Gill cover
  ctx.lineCap = 'round';
  const [g0, g1, g2] = [at(body.gill - 0.02, 0.2), at(body.gill + 0.11, 0.52), at(body.gill - 0.05, 0.86)];
  for (const [color, width, shift] of [[withAlpha(pale, 0.55), 0.014, 0.012], [line, 0.012, 0]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = size * width;
    ctx.beginPath();
    ctx.moveTo(g0[0] + size * shift, g0[1]);
    ctx.quadraticCurveTo(g1[0] + size * shift, g1[1], g2[0] + size * shift, g2[1]);
    ctx.stroke();
  }
  ctx.restore();
  traceBody();
  ctx.strokeStyle = line;
  ctx.lineWidth = Math.max(0.8, size * 0.012);
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Lips
  const nose = at(0, 0.5);
  const lip = body.lips * size;
  for (const [dy, r] of [[0.42, 0.95], [-0.42, 1]]) {
    disc(ctx, line, nose[0] - lip * 0.1, nose[1] + dy * lip, lip * 0.86 * r, lip * 0.56 * r);
    disc(ctx, coat.trim, nose[0] - lip * 0.1, nose[1] + dy * lip, lip * 0.64 * r, lip * 0.36 * r);
  }

  // Eye
  const e = er * size;
  disc(ctx, line, ...eye, e * 1.22);
  disc(ctx, pale, ...eye, e * 1.02);
  disc(ctx, coat.iris, ...eye, e * 0.8);
  disc(ctx, ink, eye[0] - e * 0.05, eye[1], e * 0.5);
  disc(ctx, pale, eye[0] - e * 0.26, eye[1] - e * 0.28, e * 0.2);

  // The near fin lies on top of the body.
  const root = at(body.gill + 0.06, 0.62);
  const reach = body.pectoral * size;
  const fan = [-0.42, -0.14, 0.14, 0.42, 0.7, 0.98].map((a, i): Dot => {
    const far = reach * [0.86, 1, 1.04, 1, 0.86, 0.66][i];
    return [root[0] + Math.cos(a) * far, root[1] + Math.sin(a) * far];
  });
  drawFin(ctx, fan.map((_, i): Dot => [root[0], root[1] + (i - 2.5) * reach * 0.07]), fan, coat, colors, size);
}

// ── Reef ────────────────────────────────────────────────────────────────────

/** A dim coral that stands on the origin, 1 high. */
function drawCoral(ctx: Ctx, rand: Rand, color: string, shade: string, kind: number) {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  if (kind < 0.34) {
    // Branching coral
    const grow = (x: number, y: number, a: number, length: number, width: number, depth: number) => {
      const [turn, share] = rolls(rand, 2);
      const [tx, ty] = [x + Math.cos(a) * length, y + Math.sin(a) * length];
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + Math.cos(a + 0.3) * length * 0.5, y + Math.sin(a + 0.3) * length * 0.5, tx, ty);
      ctx.stroke();
      if (depth === 0) return;
      for (const side of [-1, 1]) grow(tx, ty, a + side * mix(0.3, 0.62, turn), length * mix(0.68, 0.84, share), width * 0.78, depth - 1);
    };
    grow(0, 0, -Math.PI / 2, 0.3, 0.09, 4);
  } else if (kind < 0.6) {
    // Tube sponges
    for (let i = 0; i < 5; i++) {
      const [w, h] = rolls(rand, 2);
      const [x, high, wide] = [(i - 2) * 0.17, mix(0.45, 1, h), mix(0.07, 0.1, w)];
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x * 0.5 - wide * 0.7, 0.05);
      ctx.quadraticCurveTo(x - wide, -high * 0.5, x * 1.3 - wide, -high);
      ctx.lineTo(x * 1.3 + wide, -high);
      ctx.quadraticCurveTo(x + wide, -high * 0.5, x * 0.5 + wide * 0.7, 0.05);
      ctx.fill();
      disc(ctx, color, x * 1.3, -high, wide, wide * 0.42);
      disc(ctx, shade, x * 1.3, -high, wide * 0.68, wide * 0.25);
    }
  } else if (kind < 0.82) {
    // Sea fan
    ctx.beginPath();
    ctx.ellipse(0, -0.56, 0.5, 0.44, 0, 0, TAU);
    ctx.fill();
    ctx.fillRect(-0.03, -0.2, 0.06, 0.25);
    ctx.strokeStyle = shade;
    ctx.lineWidth = 0.018;
    ctx.beginPath();
    for (let i = 0; i < 9; i++) {
      const a = mix(-Math.PI + 0.25, -0.25, i / 8);
      ctx.moveTo(0, -0.14);
      ctx.quadraticCurveTo(Math.cos(a) * 0.12, -0.45, Math.cos(a) * 0.42, -0.56 + Math.sin(a) * 0.36);
    }
    for (const r of [0.2, 0.33, 0.45]) {
      ctx.moveTo(-r * 0.95, -0.56 - r * 0.2);
      ctx.quadraticCurveTo(0, -0.56 - r * 1.4, r * 0.95, -0.56 - r * 0.2);
    }
    ctx.stroke();
  } else {
    // Brain coral
    ctx.beginPath();
    ctx.ellipse(0, 0.05, 0.62, 0.6, 0, Math.PI, TAU);
    ctx.fill();
    ctx.strokeStyle = shade;
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    for (let k = 1; k < 5; k++) {
      for (let i = 0; i <= 26; i++) {
        const a = Math.PI + (i / 26) * Math.PI;
        const r = k * 0.125 + Math.sin(i * 1.5 + k) * 0.025;
        const [x, y] = [Math.cos(a) * r * 1.03, 0.05 + Math.sin(a) * r];
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }
}

// scheme-mode: semantic — water and reef take the bluest foreground and the paper, fish coats pair up all foregrounds
export const turingFishSkins: PatternGenerator = {
  name: 'turing-fish-skins',
  displayName: 'Turing Fish Skins',
  description:
    'Big tropical fish side by side over a dim reef, each in a skin that grew by itself: mazes, spots, stripes and nets that follow the body and stretch towards the tail. Bold, exotic, reaction-diffusion, aquarium.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fishSize = getParam(options, paramDefs, 'fishSize');
    const skinScale = getParam(options, paramDefs, 'skinScale');
    const skinMix = getParam(options, paramDefs, 'skinMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / granularity;

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.35, 0.5, 0.65].map((t) => lerpColor(ink, pale, t));
    const dark = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const blue = nearestHue(colors, 200);
    const [shallow, deep] = dark
      ? [lerpColor(ink, blue, 0.5), lerpColor(ink, blue, 0.12)]
      : [lerpColor(lighten(blue, 0.8), pale, 0.3), lighten(blue, 0.42)];
    const line = lerpColor(ink, deep, 0.12);

    const water = ctx.createLinearGradient(0, 0, 0, height);
    water.addColorStop(0, shallow);
    water.addColorStop(1, deep);
    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    // Sunbeams
    for (let i = 0; i < 7; i++) {
      const [at, wide, strength] = rolls(place(1, i), 3);
      const x = (i + at) * (width / 6) - width * 0.1;
      const beam = ctx.createLinearGradient(0, 0, 0, height * 0.8);
      beam.addColorStop(0, withAlpha(pale, mix(0.1, 0.24, strength)));
      beam.addColorStop(1, withAlpha(pale, 0));
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + short * mix(0.06, 0.16, wide), 0);
      ctx.lineTo(x + short * mix(0.0, 0.2, wide), height * 0.8);
      ctx.lineTo(x - short * 0.25, height * 0.8);
      ctx.fill();
    }
    // Reef in three rows, dimmer towards the back
    const zoom = granularity ** -0.45;
    for (const [row, [high, haze]] of ([[0.72, 0.78], [0.5, 0.62], [0.32, 0.4]] as const).entries()) {
      const step = short * 0.25 * zoom;
      const count = Math.ceil(width / 2 / step) + 1;
      for (let i = -count; i <= count; i++) {
        const own = place(2, row, i);
        const [dx, tall, tint, kind, flip] = rolls(own, 5);
        const color = lerpColor(lerpColor(pick(colors, tint), ink, 0.15), row === 0 ? lerpColor(shallow, deep, 0.6) : deep, haze);
        const size = short * high * mix(0.62, 1.05, tall) * zoom;
        ctx.save();
        ctx.translate(width / 2 + (i + dx + row * 0.4) * step, height + size * 0.03);
        ctx.scale(flip < 0.5 ? -size : size, size);
        drawCoral(ctx, forkRand(own), color, lerpColor(color, deep, 0.45), kind);
        ctx.restore();
      }
    }

    // ── Fish ──
    const slot = 0.56 * unit * fishSize;
    const [stepX, stepY] = [slot * 1.1, slot * 0.58];
    const [shiftX, shiftY, ...order] = rolls(place(3), 2 + SKINS.length + BODIES.length);
    const ranked = <T,>(list: readonly T[], keys: readonly number[]) => list.map((item, i) => ({ item, key: keys[i] })).sort((p, q) => p.key - q.key).map(({ item }) => item);
    const bodies = ranked(BODIES, order.slice(SKINS.length));
    const skins = ranked(SKINS, order).slice(0, Math.max(2, Math.round(skinMix * SKINS.length)));
    const grown = new Map<string, { mark: Dot[][]; core: Dot[][]; cols: number; rows: number }>();
    const [cols, rows] = [Math.ceil(width / 2 / stepX) + 1, Math.ceil(height / 2 / stepY) + 1];
    // Shoals of fry pass behind the large fish.
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [dx, dy, chance, tint, many, turn] = rolls(place(6, row, col), 6);
        if (chance > 0.55) continue;
        const own = place(7, row, col);
        const x = width / 2 + (col + dx) * stepX;
        const y = height / 2 + (row + 0.5 + (dy - 0.5) * 0.4) * stepY;
        const color = lerpColor(pick(colors, tint), dark ? pale : ink, 0.25);
        const facing = turn < 0.5 ? 1 : -1;
        for (let i = 0; i < 5 + Math.floor(many * 6); i++) {
          const [fx, fy, big] = rolls(own, 3);
          const size = slot * mix(0.05, 0.085, big);
          if (size < 4) break;
          const [px, py] = [x + (fx - 0.5) * slot * 0.7, y + (fy - 0.5) * slot * 0.22];
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(px - facing * size * 0.5, py);
          ctx.quadraticCurveTo(px - facing * size * 0.1, py - size * 0.42, px + facing * size * 0.34, py);
          ctx.quadraticCurveTo(px - facing * size * 0.1, py + size * 0.42, px - facing * size * 0.5, py);
          ctx.moveTo(px + facing * size * 0.26, py);
          ctx.lineTo(px + facing * size * 0.58, py - size * 0.24);
          ctx.lineTo(px + facing * size * 0.5, py);
          ctx.lineTo(px + facing * size * 0.58, py + size * 0.24);
          ctx.fill();
          disc(ctx, pale, px - facing * size * 0.27, py - size * 0.05, size * 0.06);
        }
      }
    }
    // Bubbles
    for (let i = 0; i < 26; i++) {
      const [bx, by, size] = rolls(place(8, i), 3);
      const [x, y, r] = [width * bx, height * by, short * mix(0.004, 0.013, size ** 2) * zoom];
      ctx.strokeStyle = withAlpha(pale, 0.6);
      ctx.lineWidth = Math.max(0.6, r * 0.22);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.stroke();
      disc(ctx, withAlpha(pale, 0.8), x - r * 0.35, y - r * 0.35, r * 0.24);
    }
    const wrap = (value: number, size: number) => ((value % size) + size) % size;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const own = place(4, row, col);
        const [dx, dy, scale, tilt, tint, second, third, extra, bend, phase, variant, turn] = rolls(own, 12);
        const shape = wrap(col + row * 3, bodies.length);
        const coatKind = wrap(col + row * 2, skins.length);
        const body = bodies[shape];
        const size = slot * 0.8 * body.fit * mix(0.84, 1.08, scale);
        const x = width / 2 + (col + (row & 1) * 0.5 + (shiftX - 0.5) + (dx - 0.5) * 0.14) * stepX;
        const y = height / 2 + (row + (shiftY - 0.5) * 0.6 + (dy - 0.5) * 0.16) * stepY;
        if (x < -size || x > width + size || y < -size * 0.8 || y > height + size * 0.8) continue;
        // Marks finer than seven pixels would blur into grey.
        const waves = clamp(Math.min(13, size / 7) / skinScale, 4, 24);
        // Small fish of all shapes share a few skins, which keeps a sea full of them fast.
        const cut = [coatKind, Math.floor(variant * 3), size > 130 ? shape : BODIES.length];
        const key = `${cut},${Math.round(waves)}`;
        let loops = grown.get(key);
        if (!loops) {
          const wide = Math.round(waves * 9);
          const tall = Math.max(14, Math.round(wide * (size > 130 ? Math.max(...body.back) + Math.max(...body.belly) : 0.55) * 0.92));
          const field = growSkin(place(5, ...cut), wide, tall, skins[coatKind]);
          loops = { mark: outlines(field, wide, tall, 0), core: outlines(field, wide, tall, 0.42), cols: wide, rows: tall };
          grown.set(key, loops);
        }
        const mark = pick(colors, tint);
        const lighter = [...colors.filter((color) => color !== mark), pale].map((color) => lerpColor(color, pale, 0.28));
        const strong = (color: string) => contrastRatio(color, mark) > 2;
        const bases = lighter.filter(strong);
        const base = bases.length > 0 ? pick(bases, second) : contrastRatio(mark, pale) > contrastRatio(mark, ink) ? pale : lerpColor(ink, mark, 0.2);
        const accent = pick(withoutColor(colors, mark), third);
        const coat: Coat = {
          base,
          mark,
          core: extra < 0.55 && size > 110 ? lerpColor(mark, extra < 0.3 ? ink : base, extra < 0.3 ? 0.55 : 0.6) : null,
          fin: lerpColor(accent, base, 0.25),
          trim: contrastRatio(accent, mark) > 1.25 ? mark : lerpColor(mark, ink, 0.4),
          iris: accent,
        };
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(turn < 0.5 ? 1 : -1, 1);
        ctx.rotate((tilt - 0.5) * 0.24);
        drawFish(ctx, body, loops, coat, { ink, pale, line }, size, mix(0.015, 0.045, bend), phase * TAU);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
