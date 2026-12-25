import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'eggSize', label: 'Egg Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament (simple to rich)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'nests', label: 'Nests and Bowls (few to many)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

interface Paint {
  ink: string;
  pale: string;
  white: string;
  gold: string;
  leaf: string;
  straw: string;
  wood: string;
  bill: string;
  colors: string[];
  shadow: string;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function trace(ctx: Ctx, points: readonly Dot[], close = false) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points, true);
  ctx.fill();
}

/** A smooth closed shape through the points. */
function soft(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

const starPoints = (r: number, tips: number, inner: number): Dot[] =>
  Array.from({ length: tips * 2 }, (_, i): Dot => {
    const a = -Math.PI / 2 + (i / (tips * 2)) * TAU;
    const d = i % 2 ? r * inner : r;
    return [Math.cos(a) * d, Math.sin(a) * d];
  });

// ── The egg: 1.15 high above and below its middle, the tip points up ─────────

const TALL = 1.15;

/** A place on the shell: `v` runs from -1 at the tip to 1 at the blunt end, `lon` around the egg. */
function onEgg(v: number, lon: number): Dot {
  const a = ((v + 1) / 2) * Math.PI;
  const w = 0.86 * Math.sin(a) * (1 - 0.15 * Math.cos(a));
  return [w * Math.sin(lon), -Math.cos(a) * TALL + w * Math.cos(lon) * 0.17];
}

const SHELL: readonly Dot[] = Array.from({ length: 44 }, (_, i): Dot => {
  const v = i < 22 ? lerp(-1, 1, i / 22) : lerp(1, -1, (i - 22) / 22);
  return onEgg(v, i < 22 ? Math.PI / 2 : -Math.PI / 2);
});

interface Pen {
  /** Ground of the shell, second colour, third colour, and the colour of the wax lines. */
  ground: string;
  second: string;
  third: string;
  wax: string;
  /** Width of a wax line, never under a pixel. */
  hair: number;
  /** Pixels in half an egg. */
  px: number;
}

const LON = 1.62;

function around(v: number, wave = 0, count = 1, turn = 0): Dot[] {
  return Array.from({ length: 25 }, (_, i) => {
    const lon = lerp(-LON, LON, i / 24);
    return onEgg(v + wave * Math.sin(lon * count + turn), lon);
  });
}

const belt = (ctx: Ctx, color: string, v0: number, v1: number) => poly(ctx, color, [...around(v0), ...around(v1).reverse()]);

/** A small flat drawing that bends with the shell. */
function onShell(v: number, lon: number, size: number, points: readonly Dot[]): Dot[] {
  const a = ((v + 1) / 2) * Math.PI;
  const wide = Math.max(0.3, Math.sin(a) * 0.86);
  return points.map(([x, y]) => onEgg(v + (y * size) / 1.65, Math.max(-LON, Math.min(LON, lon + (x * size) / wide))));
}

/** The signs that run along a belt from `v0` to `v1`. */
type Band = (ctx: Ctx, pen: Pen, v0: number, v1: number, turn: number) => void;

const steps = (count: number, turn: number) => {
  const list: number[] = [];
  const pitch = (LON * 2) / count;
  for (let i = -1; i <= count; i++) list.push(-LON + (i + turn) * pitch);
  return { list, pitch };
};
const seen = (lon: number) => Math.abs(lon) < 1.55;

const zigzag: Band = (ctx, pen, v0, v1, turn) => {
  const { list, pitch } = steps(9, turn);
  const mid = lerp(v0, v1, 0.5);
  for (const lon of list) {
    const at = (t: number, v: number) => onEgg(v, Math.max(-LON, Math.min(LON, lon + t * pitch)));
    poly(ctx, pen.second, [at(0, v1), at(0.5, v0), at(1, v1)]);
    if (pen.px > 34) poly(ctx, pen.third, [at(0.24, v1), at(0.5, mid), at(0.76, v1)]);
  }
  line(ctx, pen.wax, pen.hair * 1.4, list.flatMap((lon) => [lon, lon + pitch / 2].map((l, i) => onEgg(i ? v0 : v1, Math.max(-LON, Math.min(LON, l))))));
};

const wolfTeeth: Band = (ctx, pen, v0, v1, turn) => {
  const { list, pitch } = steps(8, turn);
  const [a, b] = [lerp(v0, v1, 0.04), lerp(v0, v1, 0.96)];
  for (const lon of list) {
    const at = (t: number, v: number) => onEgg(v, Math.max(-LON, Math.min(LON, lon + t * pitch)));
    poly(ctx, pen.wax, [at(0, a), at(0.5, b), at(1, a)]);
    poly(ctx, pen.second, [at(0.5, b), at(1, a), at(1.5, b)]);
    if (pen.px < 40) continue;
    line(ctx, pen.ground, pen.hair, [at(0.25, a), at(0.5, lerp(a, b, 0.55)), at(0.75, a)]);
    line(ctx, pen.wax, pen.hair, [at(0.78, b), at(1, lerp(a, b, 0.45)), at(1.22, b)]);
  }
};

const ladder: Band = (ctx, pen, v0, v1, turn) => {
  const { list } = steps(pen.px > 44 ? 26 : 13, turn);
  belt(ctx, pen.second, lerp(v0, v1, 0.16), lerp(v0, v1, 0.84));
  for (const lon of list) if (seen(lon)) line(ctx, pen.wax, pen.hair * 1.1, [onEgg(v0, lon), onEgg(v1, lon)], 'butt');
};

const beads: Band = (ctx, pen, v0, v1, turn) => {
  const { list } = steps(12, turn);
  const mid = (v0 + v1) / 2;
  const size = Math.min(0.075, (v1 - v0) * 0.5);
  for (const [i, lon] of list.entries()) {
    if (seen(lon)) poly(ctx, i % 2 ? pen.wax : pen.second, onShell(mid, lon, size, starPoints(1, 5, 0.86)));
  }
};

const wave: Band = (ctx, pen, v0, v1, turn) => {
  const mid = (v0 + v1) / 2;
  const height = (v1 - v0) * 0.33;
  line(ctx, pen.second, pen.hair * 3.4, around(mid, height, 5, turn * TAU));
  line(ctx, pen.wax, pen.hair * 1.3, around(mid - height * 0.34, height, 5, turn * TAU));
  if (pen.px < 40) return;
  const { list } = steps(16, turn);
  for (const [i, lon] of list.entries()) {
    const v = mid + height * 0.95 * (Math.sin(lon * 5 + turn * TAU) > 0 ? -1 : 1);
    if (seen(lon) && Math.abs(Math.sin(lon * 5 + turn * TAU)) > 0.5) poly(ctx, i % 2 ? pen.third : pen.wax, onShell(v, lon, 0.036, starPoints(1, 4, 0.8)));
  }
};

const net: Band = (ctx, pen, v0, v1, turn) => {
  const { list, pitch } = steps(pen.px > 44 ? 14 : 8, turn);
  belt(ctx, pen.second, v0, v1);
  for (const lon of list) {
    for (const way of [-1, 1]) {
      line(ctx, pen.wax, pen.hair, [0, 0.5, 1].map((t) => onEgg(lerp(v0, v1, t), Math.max(-LON, Math.min(LON, lon + way * t * pitch * 2)))), 'butt');
    }
  }
};

const wheatEar = (ctx: Ctx, pen: Pen, v: number, lon: number, size: number, turn = 0) => {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const put = (points: readonly Dot[]) => onShell(v, lon, size, points.map(([x, y]): Dot => [x * cos - y * sin, x * sin + y * cos]));
  line(ctx, pen.wax, pen.hair * 1.2, put([[0, 1], [0, 0.4], [0, -0.7]]));
  for (let i = 0; i < 5; i++) {
    const y = 0.42 - i * 0.3;
    for (const s of [-1, 1]) {
      poly(ctx, i % 2 ? pen.wax : pen.third, put([[0, y], [s * 0.3, y - 0.12], [s * 0.36, y - 0.44], [s * 0.1, y - 0.24]]));
      if (pen.px > 60) line(ctx, pen.wax, pen.hair * 0.8, put([[s * 0.36, y - 0.44], [s * 0.5, y - 0.8]]));
    }
  }
  poly(ctx, pen.third, put([[-0.11, -0.8], [0, -1.12], [0.11, -0.8], [0, -0.62]]));
};

const wheat: Band = (ctx, pen, v0, v1, turn) => {
  const { list } = steps(5, turn);
  const mid = (v0 + v1) / 2;
  for (const lon of list) if (seen(lon)) wheatEar(ctx, pen, mid, lon, (v1 - v0) * 0.78, 0.5);
};

/** A star with split rays, light on one half and dark on the other. */
function splitStar(ctx: Ctx, pen: Pen, v: number, lon: number, size: number, tips = 8) {
  for (let i = 0; i < tips; i++) {
    const at = (k: number, d: number): Dot => [Math.sin(((i + k) / tips) * TAU) * d, -Math.cos(((i + k) / tips) * TAU) * d];
    poly(ctx, pen.wax, onShell(v, lon, size, [[0, 0], at(-0.5, 0.48), at(0, 1)]));
    poly(ctx, pen.second, onShell(v, lon, size, [[0, 0], at(0.5, 0.48), at(0, 1)]));
  }
}

const stars: Band = (ctx, pen, v0, v1, turn) => {
  const { list, pitch } = steps(5, turn);
  const mid = (v0 + v1) / 2;
  for (const lon of list) {
    if (seen(lon)) splitStar(ctx, pen, mid, lon, (v1 - v0) * 0.74, 8);
    if (seen(lon + pitch / 2)) poly(ctx, pen.third, onShell(mid, lon + pitch / 2, 0.06, [[0, -1.6], [0.8, 0], [0, 1.6], [-0.8, 0]]));
  }
};

const DEER: readonly Dot[] = [
  [-0.66, -0.12], [0.28, -0.14], [0.44, -0.62], [0.7, -0.68], [0.96, -0.46], [0.72, -0.38], [0.62, 0.08], [0.5, 0.26],
  [0.6, 0.6], [0.52, 1], [0.38, 1], [0.42, 0.62], [0.24, 0.26], [-0.34, 0.24], [-0.4, 0.62], [-0.34, 1], [-0.48, 1], [-0.62, 0.58], [-0.64, 0.2], [-0.8, 0.12],
];
const ANTLERS: readonly (readonly Dot[])[] = [
  [[0.56, -0.62], [0.5, -0.95], [0.26, -1.3]], [[0.51, -0.92], [0.2, -0.96]], [[0.42, -1.08], [0.52, -1.36]],
  [[0.62, -0.64], [0.72, -0.96], [0.96, -1.2]], [[0.7, -0.92], [0.98, -0.9]],
];

function deerSign(ctx: Ctx, pen: Pen, v: number, lon: number, size: number, flip: number) {
  const put = (points: readonly Dot[]) => onShell(v, lon, size, points.map(([x, y]): Dot => [x * flip, y]));
  poly(ctx, pen.wax, put(DEER));
  for (const antler of ANTLERS) line(ctx, pen.wax, pen.hair * 1.5, put(antler));
  if (pen.px > 50) poly(ctx, pen.second, put([[-0.5, -0.02], [0, -0.04], [0.3, 0.06], [0, 0.14], [-0.5, 0.12]]));
}

const deer: Band = (ctx, pen, v0, v1, turn) => {
  const { list, pitch } = steps(3, turn);
  const [mid, size] = [lerp(v0, v1, 0.56), (v1 - v0) * 0.66];
  for (const lon of list) {
    if (seen(lon)) deerSign(ctx, pen, mid, lon, size, 1);
    if (!seen(lon + pitch / 2)) continue;
    // A small fir between the deer
    for (const y of [-0.7, -0.2, 0.3]) {
      poly(ctx, y === -0.2 ? pen.third : pen.second, onShell(mid, lon + pitch / 2, size, [[-0.26 - (y + 0.7) * 0.24, y + 0.6], [0, y - 0.3], [0.26 + (y + 0.7) * 0.24, y + 0.6]]));
    }
  }
};

const NARROW: readonly Band[] = [zigzag, ladder, beads, wave, wolfTeeth, zigzag];
const WIDE: readonly Band[] = [deer, zigzag, stars, wheat, wolfTeeth, net];

type Design = (ctx: Ctx, pen: Pen, rand: Rand) => void;

const rule = (ctx: Ctx, pen: Pen, v: number, width = 1.4) => line(ctx, pen.wax, pen.hair * width, around(v), 'butt');

const sunCap = (ctx: Ctx, pen: Pen, tip: -1 | 1, reach: number) => {
  for (let i = -5; i <= 5; i++) {
    const lon = i * 0.32;
    poly(ctx, i % 2 ? pen.second : pen.third, [onEgg(tip, 0), onEgg(tip * (1 - reach * 0.55), lon - 0.15), onEgg(tip * (1 - reach), lon), onEgg(tip * (1 - reach * 0.55), lon + 0.15)]);
  }
};

const belts: Design = (ctx, pen, rand) => {
  const [a, b, c, turn, shift] = rolls(rand, 5);
  const [low, high] = [-0.24 + shift * 0.08, 0.26 + shift * 0.08];
  belt(ctx, lerpColor(pen.ground, pen.second, 0.24), low, high);
  pick(WIDE, a)(ctx, pen, low + 0.03, high - 0.03, turn);
  pick(NARROW, b)(ctx, pen, low - 0.26, low - 0.06, turn);
  pick(NARROW, c)(ctx, pen, high + 0.06, high + 0.26, turn);
  for (const v of [low, high, low - 0.045, high + 0.045, low - 0.28, high + 0.28]) rule(ctx, pen, v);
  sunCap(ctx, pen, -1, 0.36);
  sunCap(ctx, pen, 1, 0.3);
};

const greatStar: Design = (ctx, pen, rand) => {
  const [a, turn, tips] = rolls(rand, 3);
  pick(NARROW, a)(ctx, pen, -0.78, -0.58, turn);
  pick(NARROW, a)(ctx, pen, 0.62, 0.8, turn);
  for (const v of [-0.56, -0.8, 0.6, 0.82]) rule(ctx, pen, v);
  const ring = (d: number) => onShell(0.02, 0, d, Array.from({ length: 33 }, (_, i): Dot => [Math.cos((i / 32) * TAU), Math.sin((i / 32) * TAU)]));
  poly(ctx, lerpColor(pen.ground, pen.third, 0.3), ring(0.84));
  line(ctx, pen.wax, pen.hair * 1.4, ring(0.84));
  splitStar(ctx, pen, 0.02, 0, 0.76, tips < 0.6 ? 8 : 6);
  if (pen.px > 40) {
    poly(ctx, pen.third, ring(0.16));
    for (let i = 0; i < 8; i++) {
      const at = ((i + 0.5) / 8) * TAU;
      poly(ctx, pen.wax, onShell(0.02, 0, 1, starPoints(0.055, 4, 0.7).map(([x, y]): Dot => [x + Math.sin(at) * 0.64, y - Math.cos(at) * 0.64])));
    }
  }
  for (const s of [-1, 1]) wheatEar(ctx, pen, 0.02, s * 1.22, 0.4);
};

/** Meridians cut the shell into thirds, each with its own sign. */
const thirds: Design = (ctx, pen, rand) => {
  const [a, turn, lean] = rolls(rand, 3);
  const shift = (lean - 0.5) * 0.5;
  const seams = [-0.72, 0.72].map((lon) => lon + shift);
  const seam = (lon: number) => Array.from({ length: 21 }, (_, i) => onEgg(lerp(-1, 1, i / 20), lon));
  for (const lon of seams) {
    poly(ctx, pen.second, [...seam(lon - 0.15), ...seam(lon + 0.15).reverse()]);
    const teeth = pen.px > 44 ? 18 : 9;
    line(ctx, pen.wax, pen.hair * 1.4, Array.from({ length: teeth * 2 + 1 }, (_, i) => onEgg(lerp(-0.94, 0.94, i / (teeth * 2)), lon + (i % 2 ? 0.13 : -0.13))));
    for (const d of [-0.17, 0.17]) line(ctx, pen.wax, pen.hair * 1.3, seam(lon + d), 'butt');
  }
  if (a < 0.4) deerSign(ctx, pen, 0.08, shift, 0.44, turn < 0.5 ? 1 : -1);
  else if (a < 0.75) wheatEar(ctx, pen, 0.05, shift, 0.62);
  else splitStar(ctx, pen, 0.05, shift, 0.44);
  for (const v of [-0.52, 0.6]) {
    poly(ctx, pen.third, onShell(v, shift, 0.13, starPoints(1, 6, 0.5)));
    for (const s of [-1, 1]) splitStar(ctx, pen, v * 0.6, shift + s * 1.24, 0.22, 6);
  }
  sunCap(ctx, pen, -1, 0.3);
};

const chevrons: Design = (ctx, pen, rand) => {
  const [turn, count, swap] = rolls(rand, 3);
  const teeth = 6 + Math.floor(count * 3);
  const rows = pen.px > 34 ? 9 : 6;
  const edge = (v: number, flip = 1): Dot[] => Array.from({ length: teeth * 2 + 3 }, (_, i) => {
    const lon = Math.max(-LON, Math.min(LON, lerp(-LON, LON, (i - 1 + turn) / (teeth * 2))));
    return onEgg(Math.max(-1, Math.min(1, v + (i % 2 ? 0.1 : -0.1) * flip)), lon);
  });
  for (let i = 0; i < rows; i++) {
    const [v0, v1] = [lerp(-0.86, 0.9, i / rows), lerp(-0.86, 0.9, (i + 1) / rows)];
    const color = [pen.second, pen.ground, pen.third, pen.ground][(i + Math.floor(swap * 4)) % 4];
    poly(ctx, color, [...edge(v0), ...edge(v1).reverse()]);
    line(ctx, pen.wax, pen.hair * 1.4, edge(v0));
    if (color === pen.ground && pen.px > 50) line(ctx, pen.wax, pen.hair * 0.9, edge(lerp(v0, v1, 0.5)));
  }
  line(ctx, pen.wax, pen.hair * 1.4, edge(0.9));
};

/** Drops of wax pulled out with a pin head, in wreaths. */
const pulledDrops: Design = (ctx, pen, rand) => {
  const turn = rand();
  const drop = (v: number, lon: number, a: number, from: number, long: number, color: string) => {
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const shape: Dot[] = [[from, 0], [from + 0.05, 0.05], [from + 0.13, 0.055], [from + long, 0], [from + 0.13, -0.055], [from + 0.05, -0.05]];
    poly(ctx, color, onShell(v, lon, 1, shape.map(([x, y]): Dot => [x * cos - y * sin, x * sin + y * cos])));
  };
  for (const [v, lon, size] of [[0.02, 0, 1], [-0.62, 0.75, 0.6], [-0.6, -0.8, 0.6], [0.62, 0.8, 0.62], [0.64, -0.72, 0.62], [0.02, 1.35, 0.7], [0.02, -1.35, 0.7]]) {
    const petals = size === 1 ? 12 : 8;
    for (let i = 0; i < petals; i++) {
      const a = ((i + turn) / petals) * TAU;
      drop(v, lon, a, 0.12 * size, 0.42 * size, i % 2 ? pen.second : pen.wax);
      if (size === 1 && pen.px > 40) drop(v, lon, a + Math.PI / petals, 0.5, 0.2, pen.third);
    }
    poly(ctx, pen.third, onShell(v, lon, 0.09 * size, starPoints(1, 6, 0.86)));
  }
};

const simple: Design = (ctx, pen, rand) => {
  const [kind, turn] = rolls(rand, 2);
  if (kind < 0.3) {
    zigzag(ctx, { ...pen, third: pen.second }, -0.1, 0.16, turn);
    for (const v of [-0.17, 0.23]) rule(ctx, pen, v, 2.4);
  } else if (kind < 0.55) {
    poly(ctx, pen.second, [...around(0.12, 0.05, 4, turn * TAU), [1.2, 1.4], [-1.2, 1.4]]);
    line(ctx, pen.wax, pen.hair * 2, around(0.12, 0.05, 4, turn * TAU));
  } else if (kind < 0.8) {
    for (let j = -3; j <= 3; j++) {
      for (let i = -4; i <= 4; i++) {
        const lon = (i + (j % 2 ? 0.5 : 0) + turn - 0.5) * 0.5;
        if (seen(lon)) poly(ctx, pen.wax, onShell(j * 0.24, lon, 0.052, starPoints(1, 5, 0.88)));
      }
    }
  } else {
    for (const [a, b] of [[-0.5, -0.3], [-0.12, 0.14], [0.34, 0.52]]) belt(ctx, pen.second, a, b);
  }
};

const DESIGNS: readonly Design[] = [belts, greatStar, chevrons, thirds, belts, pulledDrops, chevrons];

interface Egg {
  design: Design;
  ground: string;
  second: string;
  third: string;
  wax: string;
}

/** An egg with half its length 1.15, turned by `turn`. The light always comes from the upper left. */
function drawEgg(ctx: Ctx, egg: Egg, x: number, y: number, r: number, turn: number, paint: Paint, px: number, rand: Rand) {
  const own = px * r;
  const pen: Pen = { ground: egg.ground, second: egg.second, third: egg.third, wax: egg.wax, hair: Math.max(0.021, 0.95 / own), px: own };
  const painted = forkRand(rand);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  ctx.save();
  ctx.translate(0.14, 0.2);
  ctx.rotate(turn);
  disc(ctx, 0, 0.04, 0.94, 1.18, paint.shadow);
  ctx.restore();
  ctx.save();
  ctx.rotate(turn);
  ctx.beginPath();
  trace(ctx, SHELL, true);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = egg.ground;
  ctx.fillRect(-1.3, -1.3, 2.6, 2.6);
  if (own >= 11) egg.design(ctx, pen, painted);
  else if (egg.design === simple) belt(ctx, egg.second, -0.24, 0.26);
  else {
    belt(ctx, egg.second, -0.56, -0.2);
    belt(ctx, egg.third, -0.06, 0.16);
    belt(ctx, egg.second, 0.3, 0.6);
  }
  ctx.rotate(-turn);
  const shade = ctx.createRadialGradient(-0.3, -0.42, 0.3, -0.1, -0.12, 1.32);
  const deep = lerpColor(lerpColor(egg.ground, paint.ink, 0.75), '#000000', 0.15);
  shade.addColorStop(0, withAlpha(deep, 0));
  shade.addColorStop(0.55, withAlpha(deep, 0.1));
  shade.addColorStop(1, withAlpha(deep, 0.62));
  ctx.fillStyle = shade;
  ctx.fillRect(-1.4, -1.4, 2.8, 2.8);
  const shine = ctx.createRadialGradient(-0.32, -0.46, 0, -0.32, -0.46, 0.5);
  shine.addColorStop(0, withAlpha(paint.white, 0.6));
  shine.addColorStop(0.45, withAlpha(paint.white, 0.2));
  shine.addColorStop(1, withAlpha(paint.white, 0));
  ctx.fillStyle = shine;
  ctx.fillRect(-1.4, -1.4, 2.8, 2.8);
  ctx.restore();
  ctx.beginPath();
  trace(ctx, SHELL, true);
  ctx.strokeStyle = lerpColor(egg.ground, paint.ink, 0.62);
  ctx.lineWidth = Math.max(0.026, 0.9 / own);
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

// ── Nests, bowls and baskets: a circle of radius 1 ──────────────────────────

type Fill = (ctx: Ctx, count: number, size: number) => void;

function straws(ctx: Ctx, tones: readonly string[], count: number, from: number, to: number, width: number, rand: Rand) {
  tones.forEach((tone) => {
    ctx.strokeStyle = tone;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < count / tones.length; i++) {
      const [a, d, long, lean] = rolls(rand, 4);
      const start = a * TAU;
      const [r0, sweep] = [lerp(from, to, d), 0.35 + long * 0.5];
      const r1 = r0 + (lean - 0.5) * 0.26;
      const mid = start + sweep / 2;
      ctx.moveTo(Math.cos(start) * r0, Math.sin(start) * r0);
      ctx.quadraticCurveTo((Math.cos(mid) * (r0 + r1) * 0.5) / Math.cos(sweep / 2), (Math.sin(mid) * (r0 + r1) * 0.5) / Math.cos(sweep / 2), Math.cos(start + sweep) * r1, Math.sin(start + sweep) * r1);
    }
    ctx.stroke();
  });
}

function drawNest(ctx: Ctx, paint: Paint, px: number, rand: Rand, fill: Fill, count: number) {
  const { straw, ink, pale, leaf } = paint;
  const tones = [0.5, 0.32, 0.12].map((t) => lerpColor(straw, ink, t)).concat([0.18, 0.45].map((t) => lerpColor(straw, pale, t)));
  const [under, over, extra] = [forkRand(rand), forkRand(rand), forkRand(rand)];
  const many = px > 90 ? 1 : px > 45 ? 0.5 : 0.25;
  const width = Math.max(0.026, 1 / px);
  disc(ctx, 0.05, 0.08, 1, 0.98, paint.shadow);
  disc(ctx, 0, 0, 0.9, 0.88, lerpColor(straw, ink, 0.42));
  straws(ctx, tones, 190 * many, 0.7, 0.98, width, under);
  disc(ctx, 0, 0, 0.7, 0.68, lerpColor(straw, ink, 0.66));
  straws(ctx, tones.slice(0, 3), 60 * many, 0.1, 0.66, width, extra);
  fill(ctx, count, 0.86);
  straws(ctx, tones, 110 * many, 0.76, 0.93, width, over);
  // Feathers, leaves and loose ends that were woven in
  for (let i = 0; i < 6; i++) {
    const [a, kind, lean] = rolls(extra, 3);
    ctx.save();
    ctx.rotate(((i + a * 0.7) / 6) * TAU);
    ctx.translate(0.82, 0);
    ctx.rotate(1.2 + lean * 0.8);
    if (kind < 0.45) {
      soft(ctx, lerpColor(leaf, ink, 0.12), [[-0.02, 0], [0.1, -0.075], [0.3, 0], [0.1, 0.075]]);
      line(ctx, lerpColor(leaf, pale, 0.4), width * 0.7, [[0, 0], [0.24, 0]]);
    } else line(ctx, tones[4], width, [[-0.2, 0.02], [0.14, 0], [0.36, -0.08]]);
    ctx.restore();
  }
}

function drawBowl(ctx: Ctx, paint: Paint, px: number, rand: Rand, fill: Fill, count: number) {
  const { ink, pale, white, colors, gold } = paint;
  const [a, b] = rolls(rand, 2);
  const glaze = pick([lerpColor(pale, white, 0.4), ...colors], a);
  const mark = contrastingColor(glaze, [pick(withoutColor(colors, glaze), b), ink, pale], 1.8);
  const width = Math.max(0.022, 1 / px);
  const ring = (r: number, color: string) => disc(ctx, 0, 0, r, r, color);
  disc(ctx, 0.08, 0.13, 1, 1, paint.shadow);
  ring(0.98, lerpColor(glaze, ink, 0.4));
  ring(0.955, glaze);
  const teeth = 28;
  const at = (i: number, r: number): Dot => [Math.cos((i / (teeth * 2)) * TAU) * r, Math.sin((i / (teeth * 2)) * TAU) * r];
  poly(ctx, mark, Array.from({ length: teeth * 2 }, (_, i) => at(i, i % 2 ? 0.92 : 0.83)));
  poly(ctx, glaze, Array.from({ length: teeth * 2 }, (_, i) => at(i, i % 2 ? 0.87 : 0.78)));
  if (px > 60) for (let i = 0; i < teeth; i++) disc(ctx, ...at(i * 2 + 1, 0.835), 0.014, 0.014, contrastingColor(glaze, [gold, mark], 1.5));
  ring(0.77, mark);
  ring(0.755, lerpColor(glaze, ink, 0.34));
  const inside = ctx.createRadialGradient(0.16, 0.2, 0.2, 0, 0, 0.76);
  inside.addColorStop(0, withAlpha(lerpColor(glaze, pale, 0.3), 0.9));
  inside.addColorStop(1, withAlpha(lerpColor(glaze, ink, 0.4), 0.9));
  ctx.fillStyle = inside;
  ctx.beginPath();
  ctx.arc(0, 0, 0.755, 0, TAU);
  ctx.fill();
  fill(ctx, count, 0.88);
  ctx.strokeStyle = withAlpha(white, 0.75);
  ctx.lineWidth = width * 1.3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, 0.945, 3.5, 4.5);
  ctx.stroke();
}

function drawBasket(ctx: Ctx, paint: Paint, px: number, rand: Rand, fill: Fill, count: number) {
  const { ink, pale, white, straw, wood, colors } = paint;
  const [tone, clothRoll, turn] = rolls(rand, 3);
  const cane = tone < 0.5 ? straw : wood;
  const [dark, light] = [lerpColor(cane, ink, 0.42), lerpColor(cane, pale, 0.34)];
  const cloth = pick(colors, clothRoll);
  const mark = contrastingColor(cloth, [lerpColor(pale, white, 0.4), ink], 1.7);
  ctx.save();
  ctx.rotate((turn - 0.5) * 0.7);
  disc(ctx, 0.08, 0.13, 1, 0.9, paint.shadow);
  disc(ctx, 0, 0, 0.98, 0.86, dark);
  // Woven rim: canes that go over and under
  const strands = px > 60 ? 30 : 18;
  for (let i = 0; i < strands; i++) {
    const a = (i / strands) * TAU;
    const at = (d: number, r: number): Dot => [Math.cos(a + d) * r * 0.98, Math.sin(a + d) * r * 0.86];
    line(ctx, i % 2 ? cane : light, 0.085, [at(-0.09, 0.95), at(0.05, 0.9), at(0.2, 0.8)]);
  }
  // Cloth with a zigzag hem
  const lobes = 14;
  const hem = (grow: number) => Array.from({ length: lobes * 2 }, (_, i): Dot => {
    const a = (i / (lobes * 2)) * TAU;
    const r = (i % 2 ? 0.86 : 0.74) + grow;
    return [Math.cos(a) * r * 0.98, Math.sin(a) * r * 0.86];
  });
  poly(ctx, mark, hem(0.022));
  poly(ctx, cloth, hem(0));
  disc(ctx, 0, 0, 0.68, 0.58, lerpColor(cloth, ink, 0.4));
  if (px > 50) for (const [x, y] of hem(-0.07)) disc(ctx, x, y, 0.016, 0.016, mark);
  fill(ctx, count, 0.86);
  // Handle, bound with cane
  const arch = (d: number): Dot[] => Array.from({ length: 17 }, (_, i): Dot => {
    const t = i / 16;
    return [lerp(-0.95, 0.95, t), -0.06 - 0.3 * Math.sin(t * Math.PI) + d];
  });
  line(ctx, paint.shadow, 0.12, arch(0.12), 'butt');
  line(ctx, dark, 0.13, arch(0));
  line(ctx, cane, 0.095, arch(-0.005));
  const turns = px > 60 ? 26 : 13;
  for (let i = 1; i < turns; i++) {
    const t = i / turns;
    const [x, y] = [lerp(-0.95, 0.95, t), -0.06 - 0.3 * Math.sin(t * Math.PI)];
    line(ctx, i % 2 ? dark : light, Math.max(0.018, 0.8 / px), [[x - 0.018, y - 0.045], [x + 0.018, y + 0.045]], 'butt');
  }
  ctx.restore();
}

// ── Other things on the table: they fit in a circle of radius 1 ─────────────

type Thing = (ctx: Ctx, paint: Paint, color: string, rand: Rand) => void;

function chickBody(ctx: Ctx, paint: Paint, x: number, y: number, s: number) {
  const down = lerpColor(paint.gold, paint.pale, 0.15);
  const [dark, light] = [lerpColor(down, paint.ink, 0.22), lerpColor(down, paint.white, 0.45)];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  const fluff = (cx: number, cy: number, rx: number, ry: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx, Array.from({ length: 44 }, (_, i): Dot => {
      const a = (i / 44) * TAU;
      const d = i % 2 ? 1.07 : 0.97;
      return [cx + Math.cos(a) * rx * d, cy + Math.sin(a) * ry * d];
    }), true);
    ctx.fill();
  };
  poly(ctx, dark, [[-0.5, 0.04], [-0.92, -0.18], [-0.78, 0.06], [-0.9, 0.2], [-0.5, 0.3]]);
  fluff(-0.08, 0.2, 0.62, 0.5, down);
  soft(ctx, dark, [[-0.6, 0.34], [-0.1, 0.54], [0.4, 0.4], [0.2, 0.66], [-0.3, 0.68]]);
  fluff(0.3, -0.36, 0.4, 0.38, down);
  soft(ctx, light, [[0.02, 0], [0.4, 0], [0.46, 0.3], [0.2, 0.44], [0, 0.26]]);
  soft(ctx, dark, [[-0.44, 0.06], [-0.06, 0.02], [0.08, 0.2], [-0.12, 0.4], [-0.5, 0.3], [-0.62, 0.12]]);
  soft(ctx, down, [[-0.42, 0.04], [-0.06, 0], [0.04, 0.16], [-0.12, 0.3], [-0.46, 0.22]]);
  poly(ctx, paint.bill, [[0.66, -0.46], [0.98, -0.34], [0.66, -0.2]]);
  line(ctx, lerpColor(paint.bill, paint.ink, 0.4), 0.03, [[0.68, -0.33], [0.94, -0.34]]);
  disc(ctx, 0.44, -0.42, 0.066, 0.075, paint.ink);
  disc(ctx, 0.42, -0.45, 0.024, 0.024, paint.white);
  disc(ctx, 0.36, -0.22, 0.08, 0.05, withAlpha(paint.bill, 0.45));
  ctx.restore();
}

const chick: Thing = (ctx, paint, _color, rand) => {
  const [flip, legs] = rolls(rand, 2);
  ctx.scale(flip < 0.5 ? 0.96 : -0.96, 0.96);
  disc(ctx, 0.04, 0.9, 0.62, 0.12, paint.shadow);
  for (const x of [-0.18, 0.14]) {
    const foot = x + (legs - 0.5) * 0.2;
    line(ctx, paint.bill, 0.07, [[x, 0.6], [foot, 0.88]]);
    line(ctx, paint.bill, 0.055, [[foot - 0.12, 0.93], [foot, 0.88], [foot + 0.17, 0.91]]);
  }
  chickBody(ctx, paint, 0, 0, 1);
};

const hatched: Thing = (ctx, paint, color, rand) => {
  ctx.scale(rand() < 0.5 ? 1 : -1, 1);
  const inside = lerpColor(paint.pale, paint.white, 0.4);
  const mark = contrastingColor(color, [paint.pale, paint.ink], 1.7);
  disc(ctx, 0.1, 0.8, 0.8, 0.2, paint.shadow);
  soft(ctx, lerpColor(inside, paint.ink, 0.2), [[-0.72, 0.2], [0, 0.02], [0.72, 0.2], [0.5, 0.5], [-0.5, 0.5]]);
  chickBody(ctx, paint, -0.02, -0.06, 0.82);
  const rim: Dot[] = [[-0.74, 0.18], [-0.52, 0.36], [-0.34, 0.2], [-0.12, 0.42], [0.08, 0.22], [0.3, 0.42], [0.5, 0.22], [0.74, 0.18]];
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, rim);
  ctx.bezierCurveTo(0.84, 1.14, -0.84, 1.14, -0.74, 0.18);
  ctx.fill();
  line(ctx, inside, 0.05, rim);
  line(ctx, mark, 0.05, Array.from({ length: 13 }, (_, i): Dot => [lerp(-0.68, 0.68, i / 12), (i % 2 ? 0.52 : 0.64) + 0.06 * Math.sin((i / 12) * Math.PI)]));
  line(ctx, mark, 0.035, [[-0.56, 0.72], [0, 0.8], [0.56, 0.72]]);
};

const candle: Thing = (ctx, paint) => {
  const { gold, ink, pale, white, wood } = paint;
  const wax = lerpColor(gold, pale, 0.45);
  const glow = ctx.createRadialGradient(0, -0.66, 0, 0, -0.66, 0.9);
  glow.addColorStop(0, withAlpha(lerpColor(gold, white, 0.5), 0.75));
  glow.addColorStop(1, withAlpha(lerpColor(gold, white, 0.3), 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-0.95, -1.6, 1.9, 1.9);
  disc(ctx, 0.08, 0.74, 0.72, 0.24, paint.shadow);
  const metal = lerpColor(wood, ink, 0.35);
  ctx.strokeStyle = metal;
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.arc(0.68, 0.56, 0.17, 0, TAU);
  ctx.stroke();
  disc(ctx, 0, 0.64, 0.66, 0.22, metal);
  disc(ctx, 0, 0.6, 0.6, 0.17, lerpColor(metal, pale, 0.3));
  poly(ctx, wax, [[-0.21, -0.32], [0.21, -0.34], [0.22, 0.6], [-0.22, 0.6]]);
  disc(ctx, 0, 0.6, 0.22, 0.07, wax);
  poly(ctx, lerpColor(wax, ink, 0.2), [[0.07, -0.3], [0.21, -0.34], [0.22, 0.62], [0.09, 0.66]]);
  soft(ctx, lerpColor(wax, white, 0.45), [[-0.24, -0.32], [0, -0.42], [0.22, -0.32], [0.24, -0.02], [0.15, -0.14], [0.04, -0.2], [-0.05, 0.16], [-0.13, -0.12], [-0.22, 0.02]]);
  line(ctx, ink, 0.035, [[0, -0.38], [0.02, -0.52]]);
  soft(ctx, lerpColor(gold, paint.bill, 0.6), [[0.02, -1.08], [0.15, -0.74], [0.11, -0.52], [0, -0.46], [-0.11, -0.52], [-0.13, -0.74]]);
  soft(ctx, lerpColor(gold, white, 0.65), [[0.01, -0.86], [0.07, -0.68], [0.05, -0.54], [-0.05, -0.54], [-0.06, -0.68]]);
};

const dyePot: Thing = (ctx, paint, color, rand) => {
  const { ink, pale, white } = paint;
  const [a, b] = rolls(rand, 2);
  const jar = lerpColor(pale, white, 0.4);
  const mark = contrastingColor(jar, [pick(paint.colors, a), ink], 1.7);
  disc(ctx, 0.12, 0.66, 0.76, 0.28, paint.shadow);
  ctx.fillStyle = jar;
  ctx.beginPath();
  ctx.moveTo(-0.7, -0.2);
  ctx.bezierCurveTo(-0.72, 0.5, -0.6, 0.84, 0, 0.86);
  ctx.bezierCurveTo(0.6, 0.84, 0.72, 0.5, 0.7, -0.2);
  ctx.fill();
  soft(ctx, lerpColor(jar, ink, 0.2), [[0.4, -0.1], [0.7, -0.2], [0.66, 0.4], [0.4, 0.76], [0.14, 0.84], [0.4, 0.4]]);
  line(ctx, mark, 0.075, Array.from({ length: 15 }, (_, i): Dot => [lerp(-0.66, 0.66, i / 14), (i % 2 ? 0.2 : 0.42) + 0.1 * Math.sin((i / 14) * Math.PI)]));
  disc(ctx, 0, -0.2, 0.71, 0.25, lerpColor(jar, ink, 0.14));
  disc(ctx, 0, -0.19, 0.62, 0.2, lerpColor(color, ink, 0.12));
  disc(ctx, -0.14, -0.23, 0.36, 0.08, lerpColor(color, white, 0.28));
  // An egg that bathes in the dye, or a brush
  if (b < 0.55) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(-1, -1.3, 2, 1.14);
    ctx.clip();
    disc(ctx, 0.1, -0.3, 0.33, 0.44, jar);
    disc(ctx, 0.2, -0.24, 0.24, 0.38, lerpColor(jar, ink, 0.12));
    ctx.restore();
    ctx.strokeStyle = lerpColor(color, white, 0.4);
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.ellipse(0.1, -0.16, 0.36, 0.09, 0, 0, Math.PI);
    ctx.stroke();
  } else {
    line(ctx, paint.wood, 0.1, [[0.06, -0.18], [0.44, -1.1]]);
    line(ctx, lerpColor(paint.wood, pale, 0.4), 0.03, [[0.04, -0.24], [0.4, -1.08]]);
  }
};

const brush: Thing = (ctx, paint, color, rand) => {
  const { wood, ink, pale, gold } = paint;
  const turn = rand() * TAU;
  ctx.rotate(turn);
  // A trial stroke beside the brush
  line(ctx, color, 0.13, Array.from({ length: 9 }, (_, i): Dot => [-0.56 + i * 0.15, i % 2 ? 0.34 : 0.58]));
  line(ctx, paint.shadow, 0.12, [[-0.9, -0.04], [0.5, -0.04]]);
  soft(ctx, wood, [[-1, -0.14], [-0.5, -0.2], [0.3, -0.21], [0.3, -0.05], [-0.5, -0.07], [-1, -0.1]]);
  line(ctx, lerpColor(wood, pale, 0.5), 0.03, [[-0.9, -0.14], [0.2, -0.17]]);
  poly(ctx, lerpColor(gold, pale, 0.3), [[0.28, -0.22], [0.52, -0.23], [0.52, -0.03], [0.28, -0.04]]);
  line(ctx, lerpColor(gold, ink, 0.4), 0.025, [[0.36, -0.22], [0.36, -0.04]], 'butt');
  line(ctx, lerpColor(gold, ink, 0.4), 0.025, [[0.44, -0.22], [0.44, -0.04]], 'butt');
  soft(ctx, lerpColor(wood, ink, 0.55), [[0.5, -0.23], [0.72, -0.28], [0.98, -0.1], [0.72, -0.01], [0.5, -0.03]]);
  soft(ctx, color, [[0.68, -0.27], [0.84, -0.22], [1.04, -0.1], [0.84, -0.04], [0.68, -0.02], [0.74, -0.14]]);
};

const willow: Thing = (ctx, paint, _color, rand) => {
  const [turn, bend] = rolls(rand, 2);
  ctx.rotate(turn * TAU);
  const at = (t: number): Dot => [lerp(-1, 1, t), (bend - 0.5) * Math.sin(t * Math.PI) * 0.7];
  line(ctx, lerpColor(paint.wood, paint.ink, 0.4), 0.075, Array.from({ length: 9 }, (_, i) => at(i / 8)));
  const fur = lerpColor(paint.pale, paint.white, 0.3);
  for (let i = 0; i < 7; i++) {
    const [x, y] = at(0.2 + i * 0.13);
    const s = i % 2 ? 1 : -1;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(s * 0.62);
    disc(ctx, 0.03, 0, 0.1, 0.07, lerpColor(paint.wood, paint.ink, 0.25));
    disc(ctx, 0.17, 0, 0.17, 0.095, lerpColor(fur, paint.ink, 0.26));
    disc(ctx, 0.16, -0.02, 0.15, 0.07, fur);
    ctx.restore();
  }
};

const feather: Thing = (ctx, paint, color, rand) => {
  ctx.rotate(rand() * TAU);
  soft(ctx, color, [[-0.7, 0], [-0.3, -0.26], [0.3, -0.3], [0.86, -0.06], [0.4, 0.24], [-0.3, 0.22]]);
  soft(ctx, lerpColor(color, paint.white, 0.35), [[-0.6, 0], [-0.2, -0.18], [0.3, -0.21], [0.74, -0.06], [0.1, 0]]);
  for (const x of [-0.2, 0.12, 0.42]) line(ctx, lerpColor(color, paint.ink, 0.3), 0.035, [[x, 0], [x + 0.17, 0.22]]);
  line(ctx, lerpColor(paint.pale, color, 0.2), 0.055, [[-1, 0.06], [-0.3, 0], [0.8, -0.05]]);
};

const daisy: Thing = (ctx, paint, _color, rand) => {
  const turn = rand();
  const petal = lerpColor(paint.pale, paint.white, 0.5);
  soft(ctx, lerpColor(paint.leaf, paint.ink, 0.1), [[0.3, 0.3], [0.9, 0.5], [0.96, 0.92], [0.5, 0.86]]);
  for (let i = 0; i < 11; i++) {
    ctx.save();
    ctx.rotate(((i + turn) / 11) * TAU);
    disc(ctx, 0.52, 0.02, 0.36, 0.14, lerpColor(petal, paint.ink, 0.22));
    disc(ctx, 0.5, 0, 0.35, 0.12, petal);
    ctx.restore();
  }
  disc(ctx, 0, 0, 0.25, 0.25, lerpColor(paint.gold, paint.ink, 0.16));
  disc(ctx, -0.03, -0.04, 0.2, 0.2, paint.gold);
};

const tulip: Thing = (ctx, paint, color, rand) => {
  ctx.rotate((rand() - 0.5) * 1.6);
  const { leaf, ink, pale } = paint;
  const bloom = contrastingColor(leaf, [color, ...paint.colors], 1.2);
  line(ctx, lerpColor(leaf, ink, 0.15), 0.1, [[0, -0.2], [0.03, 0.4], [-0.02, 1]]);
  soft(ctx, leaf, [[0, 0.96], [-0.2, 0.5], [-0.62, 0.02], [-0.5, 0.56], [-0.16, 0.94]]);
  soft(ctx, lerpColor(leaf, pale, 0.2), [[0, 0.98], [0.22, 0.6], [0.56, 0.24], [0.44, 0.7], [0.14, 0.98]]);
  soft(ctx, lerpColor(bloom, ink, 0.25), [[-0.1, -0.1], [-0.12, -0.86], [0.02, -1], [0.16, -0.84], [0.12, -0.1]]);
  soft(ctx, bloom, [[0, -0.08], [-0.34, -0.2], [-0.42, -0.6], [-0.34, -0.96], [-0.06, -0.6]]);
  soft(ctx, lerpColor(bloom, paint.white, 0.25), [[0, -0.08], [0.34, -0.2], [0.42, -0.6], [0.32, -0.96], [0.04, -0.6], [-0.14, -0.3]]);
};

/** A speckled quail egg. */
const quail: Thing = (ctx, paint, _color, rand) => {
  const [turn, tone] = rolls(rand, 2);
  const shell = lerpColor(paint.pale, tone < 0.5 ? paint.gold : paint.colors[0], 0.14);
  ctx.rotate(turn * TAU);
  disc(ctx, 0.1, 0.16, 0.62, 0.84, paint.shadow);
  soft(ctx, shell, [[0, -0.88], [0.44, -0.5], [0.62, 0.16], [0.4, 0.68], [0, 0.82], [-0.4, 0.68], [-0.62, 0.16], [-0.44, -0.5]]);
  soft(ctx, lerpColor(shell, paint.ink, 0.18), [[0.44, -0.5], [0.62, 0.16], [0.4, 0.68], [0, 0.82], [0.3, 0.36], [0.4, -0.1]]);
  for (let i = 0; i < 13; i++) {
    const [a, d, s] = rolls(rand, 3);
    disc(ctx, Math.cos(a * TAU) * Math.sqrt(d) * 0.46, Math.sin(a * TAU) * Math.sqrt(d) * 0.64, 0.035 + s * 0.06, 0.03 + s * 0.05, lerpColor(paint.wood, paint.ink, 0.4), a * 4);
  }
};

const SMALL: readonly Thing[] = [quail, feather, daisy, willow, quail, tulip];

// ── Table cloth ─────────────────────────────────────────────────────────────

function drawCloth(ctx: Ctx, halfX: number, halfY: number, bg: string, paint: Paint, px: number, place: (...at: number[]) => Rand) {
  const weave = contrastRatio(bg, '#ffffff') < 4 ? lerpColor(bg, paint.ink, 0.07) : lerpColor(bg, paint.pale, 0.075);
  const [pitch, tooth] = [0.048, 0.03];
  const cols = Math.ceil(halfX / tooth) + 1;
  if (px > 95) {
    ctx.strokeStyle = weave;
    ctx.lineWidth = Math.max(0.0085, 0.9 / px);
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    for (let j = Math.floor(-halfY / pitch) - 1; j <= Math.ceil(halfY / pitch) + 1; j++) {
      trace(ctx, Array.from({ length: cols * 2 + 1 }, (_, i): Dot => [(i - cols) * tooth, j * pitch + ((i - cols) % 2 ? 0.024 : 0)]));
    }
    ctx.stroke();
  }
  // Embroidered rows
  const gap = 0.78;
  const [shift] = rolls(place(90), 1);
  for (let j = Math.floor(-halfY / gap - shift) - 1; j <= Math.ceil(halfY / gap - shift); j++) {
    const y = (j + shift) * gap;
    const [tint, second] = rolls(place(91, j), 2);
    const [a, b] = [tint, second].map((roll) => lerpColor(bg, pick(paint.colors, roll), 0.62));
    const step = 0.075;
    const n = Math.ceil(halfX / step) + 1;
    const row = (dy: number, amp: number): Dot[] => Array.from({ length: n * 2 + 1 }, (_, i): Dot => [(i - n) * step, y + dy + ((i - n) % 2 ? amp : -amp)]);
    line(ctx, a, 0.022, row(0, 0.034), 'butt');
    line(ctx, b, 0.01, row(-0.034, 0.034), 'butt');
    line(ctx, b, 0.01, row(0.034, 0.034), 'butt');
    for (let i = -n; i <= n; i++) {
      const s = i % 2 ? 1 : -1;
      const [x, cy] = [i * step, y - s * 0.052];
      poly(ctx, a, [[x, cy - 0.022], [x + 0.016, cy], [x, cy + 0.022], [x - 0.016, cy]]);
    }
  }
}

// scheme-mode: semantic — palette colours for dye, nearest yellow for straw, wax and chicks
export const paintedEggBaskets: PatternGenerator = {
  name: 'painted-egg-baskets',
  displayName: 'Painted Egg Baskets',
  description:
    'Eggs painted with wax lines: zigzag bands, split stars, wheat, deer and ladders bend around every shell. They lie in straw nests, bowls and baskets on an embroidered cloth, with chicks, a candle and dye pots. Easter, spring, folk art.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const eggSize = getParam(options, paramDefs, 'eggSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const nests = getParam(options, paramDefs, 'nests');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const gold = nearestHue(colors, 46);
    const warm = hasWarmth(colors);
    const white = lerpColor(pale, '#ffffff', 0.5);
    const unit = Math.min(width, height) / granularity;
    const red = nearestHue(withoutColor(colors, gold), 14);
    const paint: Paint = {
      ink,
      pale,
      white,
      gold,
      leaf: nearestHue(colors, 120),
      straw: warm ? lerpColor(gold, '#b98a4a', 0.55) : lerpColor(gold, pale, 0.3),
      wood: warm ? lerpColor(nearestHue(colors, 28), '#9a6238', 0.6) : lerpColor(nearestHue(colors, 28), ink, 0.25),
      bill: contrastingColor(gold, [red, lerpColor(red, ink, 0.2), lerpColor(red, ink, 0.4), ink], 1.35),
      colors,
      shadow: withAlpha(lerpColor(ink, '#000000', 0.25), 0.32),
    };
    const grounds = [...colors, ...colors.map((color) => lerpColor(color, ink, 0.45)), lerpColor(pale, white, 0.4), night ? lerpColor(ink, colors[0], 0.36) : ink];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    drawCloth(ctx, width / 2 / unit, height / 2 / unit, bg, paint, unit, place);

    const [groundStart, designStart] = rolls(place(0), 2);
    const makeEgg = (stream: Rand): Egg => {
      const [a, b, c, rich, design, line2] = rolls(stream, 6);
      const ground = pick(grounds, (a + groundStart) % 1);
      const others = withoutColor(colors, ground);
      const light = [white, lerpColor(pale, gold, 0.3)];
      const second = contrastingColor(ground, [pick(others, b), ...others, pale, ink], 1.5);
      const third = contrastingColor(ground, [pick(withoutColor(others, second), c), gold, pale, ink], 1.5);
      return {
        design: rich < ornament ? pick(DESIGNS, (design + designStart) % 1) : simple,
        ground,
        second,
        third,
        wax: contrastingColor(ground, [pick(light, line2), ink], 2.2),
      };
    };

    const items = tossLayout(place(2), {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.215 * eggSize, jitter: 0.1, fill: 0.95 },
        { radius: 0.117 * eggSize, jitter: 0.12 },
        { radius: 0.077 * eggSize, jitter: 0.12 },
        { radius: 0.042 * eggSize, jitter: 0.2, fill: 0.8 },
      ],
    });
    for (const item of items) {
      const [x, y, r] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      const px = r * unit;
      const [there, kind, spin, tint, count, body, eggs] = rolls(item.rand, 7);
      const stream = forkRand(item.rand);
      const shells = forkRand(item.rand);
      const color = contrastingColor(bg, [pick(colors, tint), ...colors, ink], 1.4);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      if (item.tier === 0 && there < nests) {
        const fill: Fill = (c, n, size) => {
          const seats: readonly (readonly [number, number, number])[] = n === 3
            ? [[0, -0.38, 0.45], [-0.36, 0.22, 0.45], [0.36, 0.24, 0.45]]
            : n === 4 ? [[-0.36, -0.34, 0.42], [0.36, -0.32, 0.42], [-0.34, 0.37, 0.42], [0.36, 0.37, 0.42]]
            : [[-0.42, -0.38, 0.38], [0.4, -0.42, 0.38], [-0.44, 0.42, 0.38], [0.44, 0.38, 0.38], [0, 0.02, 0.4]];
          const turn = eggs * TAU;
          c.save();
          c.scale(size, size);
          for (const [ex, ey, er] of seats) {
            const [lean] = rolls(shells, 1);
            const [rx, ry] = [ex * Math.cos(turn) - ey * Math.sin(turn), ex * Math.sin(turn) + ey * Math.cos(turn)];
            drawEgg(c, makeEgg(shells), rx, ry, er, Math.atan2(ry, rx) + Math.PI / 2 + (lean - 0.5) * 1.5, paint, px * size, shells);
          }
          c.restore();
        };
        const n = 3 + Math.floor(count * 3);
        if (kind < 0.42) drawNest(ctx, paint, px, stream, fill, n);
        else if (kind < 0.72) drawBowl(ctx, paint, px, stream, fill, n);
        else drawBasket(ctx, paint, px, stream, fill, n);
      } else if (item.tier === 0) {
        // One great egg with a small one, or three that lean together
        if (kind < 0.55) {
          drawEgg(ctx, makeEgg(shells), 0, 0, 0.82, (spin - 0.5) * 1.6, paint, px, shells);
        } else {
          const turn = spin * TAU;
          for (let i = 0; i < 3; i++) {
            const a = turn + (i / 3) * TAU;
            drawEgg(ctx, makeEgg(shells), Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.45, a + Math.PI / 2 + (body - 0.5) * 1.4 + i * 0.4, paint, px, shells);
          }
        }
      } else if (item.tier === 1) {
        if (kind < 0.52) drawEgg(ctx, makeEgg(shells), 0, 0, 0.84, (spin - 0.5) * 3.6, paint, px, shells);
        else pick([chick, dyePot, candle, brush, hatched, willow, chick, dyePot], (kind - 0.52) / 0.48)(ctx, paint, color, stream);
      } else if (item.tier === 2) {
        if (kind < 0.74) drawEgg(ctx, makeEgg(shells), 0, 0, 0.84, spin * TAU, paint, px, shells);
        else pick([daisy, tulip, willow, feather], (kind - 0.74) / 0.26)(ctx, paint, color, stream);
      } else if (px > 5) {
        pick(SMALL, kind)(ctx, paint, color, stream);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
