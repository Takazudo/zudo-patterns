import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  forkRand,
  paintBlend,
  tossLayout,
  traceClosedPath,
  type Point,
  type Rand,
  type TossItem,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'veinDetail', label: 'Vein Detail', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'overlap', label: 'Overlap', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** A vein from its thick to its thin end. Widths are shares of the leaf's length. */
interface Vein {
  path: Dot[];
  from: number;
  to: number;
}

/**
 * One kind of leaf, 1 long. The stalk joins at the origin and the tip points up
 * (negative y).
 */
interface Leaf {
  outline: Point[];
  /** Curved through its points, or cut into points with hollow edges. */
  smooth: boolean;
  main: Vein[];
  side: Vein[];
  /** A ginkgo has forked ribs instead of a net. */
  fan?: boolean;
  /** Largest half width, which bounds the net. */
  wide: number;
}

/** Points along a curve that starts at `from`, ends at `to` and bows sideways by `bow` of its length. */
function curve(from: Dot, to: Dot, bow: number, steps = 10): Dot[] {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  return Array.from({ length: steps + 1 }, (_, i): Dot => {
    const t = i / steps;
    const lift = 4 * t * (1 - t) * bow;
    return [from[0] + dx * t - dy * lift, from[1] + dy * t + dx * lift];
  });
}

const along = (path: readonly Dot[], t: number): Dot => {
  const at = clamp01(t) * (path.length - 1);
  const i = Math.min(path.length - 2, Math.floor(at));
  return [mix(path[i][0], path[i + 1][0], at - i), mix(path[i][1], path[i + 1][1], at - i)];
};

/** Pairs of side veins that leave a main vein and bend towards its tip. */
function pairs(main: readonly Dot[], count: number, reach: (t: number) => number, slope: number, from = 0.1, to = 0.92): Vein[] {
  const veins: Vein[] = [];
  for (let i = 0; i < count; i++) {
    const t = mix(from, to, i / Math.max(1, count - 1));
    for (const side of [-1, 1]) {
      const start = along(main, Math.min(0.97, t + (side > 0 ? 0.018 : 0)));
      const ahead = along(main, Math.min(1, t + 0.05));
      const back = along(main, Math.max(0, t - 0.05));
      const heading = Math.atan2(ahead[1] - back[1], ahead[0] - back[0]) + side * slope;
      const length = reach(t);
      const end: Dot = [start[0] + Math.cos(heading) * length, start[1] + Math.sin(heading) * length];
      veins.push({ path: curve(start, end, side * 0.1), from: 0.0085, to: 0.002 });
    }
  }
  return veins;
}

/** A leaf with one midrib, described by its half width along the midrib. */
function feathered(half: (t: number) => number, veins: number, slope: number, teeth: number, rand: Rand): Leaf {
  const lean = (rand() - 0.5) * 0.16;
  const spine = Array.from({ length: 21 }, (_, i): Dot => [lean * Math.sin((i / 20) * Math.PI), -i / 20]);
  const steps = teeth > 0 ? teeth * 2 : 34;
  const rim = (side: number): Point[] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      const [x, y] = along(spine, t);
      const tooth = teeth > 0 && i % 2 === 1 ? 1.09 : 1;
      return { x: x + side * half(t) * tooth, y: y - (teeth > 0 && i % 2 === 1 ? 0.012 : 0) };
    });
  const wide = Math.max(...Array.from({ length: 20 }, (_, i) => half(i / 20)));
  return {
    outline: [...rim(1), ...rim(-1).reverse().slice(1, -1)],
    smooth: teeth === 0,
    main: [{ path: spine, from: 0.02, to: 0.003 }],
    side: pairs(spine, veins, (t) => (half(Math.min(1, t + 0.12)) * 1.06) / Math.sin(slope) + 0.02, slope, 0.05, 0.93),
    wide: wide * 1.12,
  };
}

/** A lobed leaf from the points of its right half, base first and tip last. */
function lobed(right: readonly Dot[], smooth: boolean, mains: readonly { to: Dot; bow: number; sides: number; reach: number }[], rand: Rand): Leaf {
  const skew = 1 + (rand() - 0.5) * 0.12;
  const half = right.map(([x, y]) => ({ x: x * skew, y }));
  const mirror = right
    .slice(1, -1)
    .reverse()
    .map(([x, y]) => ({ x: -x * (2 - skew), y }));
  const main: Vein[] = [];
  const side: Vein[] = [];
  for (const { to, bow, sides, reach } of mains) {
    for (const flip of to[0] === 0 ? [1] : [1, -1]) {
      const path = curve([0, 0], [to[0] * flip * (flip > 0 ? skew : 2 - skew), to[1]], bow * flip);
      main.push({ path, from: 0.017, to: 0.003 });
      side.push(...pairs(path, sides, (t) => reach * mix(1, 0.45, t), 0.8, 0.24, 0.9));
    }
  }
  return { outline: [...half, ...mirror], smooth, main, side, wide: Math.max(...right.map(([x]) => x)) * 1.08 };
}

const MAPLE: readonly Dot[] = [
  [0, 0], [0.1, 0.07], [0.22, 0.04], [0.43, 0.13], [0.36, -0.02], [0.52, -0.05], [0.4, -0.15], [0.54, -0.2],
  [0.76, -0.22], [0.68, -0.33], [0.86, -0.52], [0.66, -0.5], [0.62, -0.63], [0.46, -0.52], [0.2, -0.45],
  [0.27, -0.62], [0.41, -0.7], [0.25, -0.76], [0.22, -0.89], [0.12, -0.86], [0, -1.08],
];
const FIG: readonly Dot[] = [
  [0, 0.03], [0.12, 0.11], [0.29, 0.12], [0.38, 0.01], [0.3, -0.12], [0.24, -0.2], [0.42, -0.23], [0.62, -0.34],
  [0.67, -0.5], [0.54, -0.61], [0.36, -0.53], [0.19, -0.43], [0.21, -0.6], [0.29, -0.78], [0.23, -0.96], [0.1, -1.03], [0, -1.06],
];
const OAK: readonly Dot[] = [
  [0, 0], [0.05, -0.03], [0.18, -0.07], [0.23, -0.15], [0.11, -0.22], [0.14, -0.27], [0.31, -0.29], [0.37, -0.38], [0.27, -0.44],
  [0.14, -0.45], [0.18, -0.5], [0.36, -0.53], [0.41, -0.63], [0.3, -0.69], [0.15, -0.68], [0.17, -0.73], [0.29, -0.77], [0.3, -0.87], [0.19, -0.9],
  [0.1, -0.88], [0.12, -0.96], [0.06, -1.03], [0, -1.05],
];

/** `size` is the leaf's length in pixels: small leaves carry fewer ribs. */
type Grow = (rand: Rand, size: number) => Leaf;

const maple: Grow = (rand) =>
  lobed(MAPLE, false, [
    { to: [0, -1.04], bow: 0, sides: 5, reach: 0.34 },
    { to: [0.82, -0.5], bow: -0.05, sides: 5, reach: 0.28 },
    { to: [0.4, 0.12], bow: -0.06, sides: 3, reach: 0.15 },
  ], rand);

const fig: Grow = (rand) =>
  lobed(FIG, true, [
    { to: [0, -1.03], bow: 0, sides: 6, reach: 0.27 },
    { to: [0.61, -0.49], bow: -0.07, sides: 5, reach: 0.24 },
    { to: [0.32, 0.06], bow: -0.1, sides: 3, reach: 0.14 },
  ], rand);

const oak: Grow = (rand) => {
  const leaf = lobed(OAK, true, [{ to: [0, -1.02], bow: 0, sides: 0, reach: 0 }], rand);
  const spine = leaf.main[0].path;
  for (const [t, x, y] of [[0.06, 0.2, -0.14], [0.2, 0.34, -0.37], [0.42, 0.38, -0.61], [0.64, 0.28, -0.84], [0.82, 0.1, -0.98]] as const) {
    for (const flip of [1, -1]) {
      const path = curve(along(spine, t), [x * flip, y], -0.07 * flip);
      leaf.side.push({ path, from: 0.01, to: 0.002 }, ...pairs(path, 3, () => 0.09, 0.8, 0.35, 0.85).map((vein) => ({ ...vein, from: 0.005 })));
    }
  }
  return leaf;
};

const magnolia: Grow = (rand) => {
  const wide = 0.23 + rand() * 0.06;
  return feathered((t) => wide * Math.sin(Math.PI * t ** 0.86) ** 0.8 * (1 - 0.12 * t), 11, 0.92, 0, rand);
};

/** The heart with a long drip tip that is often dried to lace. */
const bodhi: Grow = (rand) => {
  const wide = 0.36 + rand() * 0.05;
  return feathered(
    (t) => wide * (t < 0.22 ? Math.sqrt(clamp01(1 - ((t - 0.22) / 0.24) ** 2)) : mix(1, 0, clamp01((t - 0.22) / 0.56)) ** 0.82 * 0.94 + 0.06 * (1 - clamp01((t - 0.22) / 0.78))),
    8, 1.02, 0, rand,
  );
};

const birch: Grow = (rand) => {
  const wide = 0.33 + rand() * 0.05;
  return feathered((t) => wide * (t < 0.26 ? Math.sin((t / 0.26) * Math.PI * 0.5) ** 0.7 : (1 - (t - 0.26) / 0.74) ** 0.86), 8, 0.8, 15, rand);
};

/** Round, with its stalk under the middle and ribs like the spokes of a wheel. */
const nasturtium: Grow = (rand) => {
  const [turn, wave] = [rand() * TAU, 3 + Math.floor(rand() * 3)];
  const at = (angle: number, r: number): Dot => [Math.sin(angle) * r, -0.4 - Math.cos(angle) * r];
  const radius = (angle: number) => 0.52 + 0.022 * Math.cos(angle * 9 + turn) + 0.02 * Math.sin(angle * wave + turn);
  const hub: Dot = [0, -0.36];
  const main: Vein[] = [];
  const side: Vein[] = [];
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * TAU + turn / 9;
    const path = curve(hub, at(angle, radius(angle) * 0.98), (i % 2 ? 1 : -1) * 0.03);
    main.push({ path, from: 0.015, to: 0.003 });
    for (const [t, spread] of [[0.45, 0.42], [0.68, 0.5]]) {
      for (const flip of [1, -1]) {
        const start = along(path, t);
        const tip = angle + flip * spread * (1 - t) * 0.86;
        side.push({ path: curve(start, at(tip, radius(tip) * 0.98), 0), from: 0.008, to: 0.002 });
      }
    }
  }
  return {
    outline: Array.from({ length: 40 }, (_, i) => {
      const [x, y] = at((i / 40) * TAU, radius((i / 40) * TAU));
      return { x, y };
    }),
    smooth: true,
    main,
    side,
    wide: 0.58,
  };
};

const ginkgo: Grow = (rand, size) => {
  const [open, notch, phase] = [1.12 + rand() * 0.2, 0.18 + rand() * 0.16, rand() * TAU];
  const radius = (s: number) =>
    0.94 + 0.022 * Math.sin(s * 9 + phase) + 0.014 * Math.sin(s * 21 + phase * 2) - notch * Math.exp(-((s / 0.07) ** 2)) - 0.2 * Math.abs(s) ** 5;
  const at = (s: number, r: number): Dot => [Math.sin(s * open) * r, -0.06 - Math.cos(s * open) * r * 0.94];
  const rim = Array.from({ length: 61 }, (_, i): Point => {
    const s = (i / 60) * 2 - 1;
    const [x, y] = at(s, radius(s));
    return { x, y };
  });
  const main: Vein[] = [];
  const side: Vein[] = [];
  // Every rib forks twice on its way to the rim.
  const ribs = size > 170 ? 20 : size > 90 ? 13 : 8;
  for (let i = 0; i < ribs; i++) {
    const s = (i / (ribs - 1)) * 1.9 - 0.95;
    const step = 1.9 / (ribs - 1);
    const forks = [0.3 + ((i * 7) % 5) * 0.035, 0.56 + ((i * 3) % 4) * 0.04];
    side.push({ path: [at(s * 0.8, 0.0), at(s, forks[0] * 0.6), at(s, forks[0])], from: 0.008, to: 0.005 });
    for (const a of [-1, 1]) {
      const near = s + a * step * 0.25;
      side.push({ path: [at(s, forks[0]), at(near, forks[0] + 0.1), at(near, forks[1])], from: 0.005, to: 0.004 });
      for (const b of [-1, 1]) {
        const tip = near + b * step * 0.125;
        side.push({ path: [at(near, forks[1]), at(tip, forks[1] + 0.08), at(tip, radius(tip))], from: 0.004, to: 0.0025 });
      }
    }
  }
  // The two straight sides sweep in to the stalk.
  const sweep = (flip: number) => curve([0, 0], at(flip, radius(flip)), -0.09 * flip).slice(1, -1).map(([x, y]) => ({ x, y }));
  return { outline: [{ x: 0, y: 0 }, ...sweep(1), ...rim.reverse(), ...sweep(-1).reverse()], smooth: false, main, side, fan: true, wide: 0.95 };
};

const LEAVES: readonly Grow[] = [maple, oak, ginkgo, fig, magnolia, bodhi, birch, nasturtium];

function strokeVeins(ctx: Ctx, veins: readonly Vein[], thinnest: number) {
  ctx.beginPath();
  for (const { path, from, to } of veins) {
    const last = path.length - 1;
    const sides: [Dot[], Dot[]] = [[], []];
    path.forEach(([x, y], i) => {
      const [ax, ay] = path[Math.max(0, i - 1)];
      const [bx, by] = path[Math.min(last, i + 1)];
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const half = Math.max(thinnest, mix(from, to, (i / last) ** 0.7)) / 2;
      sides[0].push([x - ((by - ay) / length) * half, y + ((bx - ax) / length) * half]);
      sides[1].unshift([x + ((by - ay) / length) * half, y - ((bx - ax) / length) * half]);
    });
    [...sides[0], ...sides[1]].forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
  }
  ctx.fill();
}

/**
 * A closed net of small cells: a honeycomb whose corners are pushed about. Walls
 * between two groups of cells are thicker, so the net has two sizes of mesh.
 */
function strokeNet(ctx: Ctx, { wide, outline }: Leaf, cell: number, group: number, widths: readonly [number, number], rand: Rand) {
  const salt = Math.floor(rand() * 4294967296);
  const roll = (a: number, b: number, c: number) => {
    let hash = Math.imul(a ^ salt, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 0x165667b1, 0x27d4eb2f);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    hash = Math.imul(hash ^ (hash >>> 12), 0x297a2d39);
    return ((hash ^ (hash >>> 15)) >>> 0) / 4294967296;
  };
  const [stepX, stepY] = [cell, cell * 0.866];
  const cols = Math.ceil(wide / stepX) + 1;
  const [firstRow, lastRow] = [Math.floor(-1.12 / stepY), Math.ceil(0.18 / stepY)];
  /** The group whose centre lies closest, on a coarse uneven grid. */
  const owner = (col: number, row: number) => {
    const x = (col + (row & 1) * 0.5) * stepX;
    const y = row * stepY;
    const [gx, gy] = [Math.floor(x / group), Math.floor(y / group)];
    let [best, id] = [Infinity, 0];
    for (let cy = gy - 1; cy <= gy + 1; cy++) {
      for (let cx = gx - 1; cx <= gx + 1; cx++) {
        const dx = (cx + 0.1 + roll(cx, cy, 1) * 0.8) * group - x;
        const dy = (cy + 0.1 + roll(cx, cy, 2) * 0.8) * group - y;
        const distance = dx * dx + dy * dy;
        if (distance < best) [best, id] = [distance, cx * 4096 + cy];
      }
    }
    return id;
  };
  const owners = new Map<number, number>();
  const groupOf = (col: number, row: number) => {
    const key = col * 65536 + row;
    let id = owners.get(key);
    if (id === undefined) owners.set(key, (id = owner(col, row)));
    return id;
  };
  /** The two corners below the centre of a cell: straight down and down to the right. */
  const corner = (col: number, row: number, which: 0 | 1): Dot => {
    const x = (col + (row & 1) * 0.5) * stepX + (which ? stepX * 0.5 : 0);
    const y = row * stepY + stepY * (which ? 1 / 3 : 2 / 3);
    return [x + (roll(col, row, 3 + which) - 0.5) * cell * 0.62, y + (roll(col, row, 5 + which) - 0.5) * cell * 0.62];
  };
  const covered = new Map<number, boolean>();
  const covers = (col: number, row: number) => {
    const key = col * 65536 + row;
    let inside = covered.get(key);
    if (inside === undefined) {
      inside = false;
      const [x, y] = [(col + (row & 1) * 0.5) * stepX, row * stepY];
      for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const [a, b] = [outline[i], outline[j]];
        if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      }
      covered.set(key, inside);
    }
    return inside;
  };
  const edges: [Dot, Dot][][] = [[], []];
  for (let row = firstRow; row <= lastRow; row++) {
    const odd = row & 1;
    for (let col = -cols; col <= cols; col++) {
      if (!covers(col, row) && !covers(col + 1, row) && !covers(col + odd, row + 1) && !covers(col + odd - 1, row + 1)) continue;
      const own = groupOf(col, row);
      const right = corner(col, row, 1);
      // Wall to the right neighbour, and the walls to the two neighbours below.
      const above = corner(col + odd, row - 1, 0);
      const below = corner(col, row, 0);
      const left = corner(col - 1, row, 1);
      edges[own === groupOf(col + 1, row) ? 0 : 1].push([above, right]);
      edges[own === groupOf(col + odd, row + 1) ? 0 : 1].push([right, below]);
      edges[own === groupOf(col + odd - 1, row + 1) ? 0 : 1].push([below, left]);
    }
  }
  widths.forEach((lineWidth, i) => {
    if (lineWidth <= 0) return;
    ctx.lineWidth = lineWidth;
    // Many short paths are far quicker to draw than one with thousands of lines.
    for (let k = 0; k < edges[i].length; k += 48) {
      ctx.beginPath();
      for (const [from, to] of edges[i].slice(k, k + 48)) {
        ctx.moveTo(from[0], from[1]);
        ctx.lineTo(to[0], to[1]);
      }
      ctx.stroke();
    }
  });
}

/** Straight-cut leaves have edges that sag a little towards the middle of the leaf. */
function traceHollow(ctx: Ctx, points: readonly Point[]) {
  ctx.moveTo(points[0].x, points[0].y);
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    const [mx, my] = [(from.x + to.x) / 2, (from.y + to.y) / 2];
    const sag = Math.hypot(to.x - from.x, to.y - from.y) * 0.16;
    const length = Math.hypot(mx, my + 0.42) || 1;
    ctx.quadraticCurveTo(mx - (mx / length) * sag, my - ((my + 0.42) / length) * sag, to.x, to.y);
  });
  ctx.closePath();
}

interface Paint {
  line: string;
  film: string;
  blend: GlobalCompositeOperation;
}

function drawLeaf(ctx: Ctx, item: TossItem, size: number, paint: Paint, detail: number) {
  const [kind, tear, holes, turn, stalkBend] = rolls(item.rand, 5);
  const leaf = LEAVES[Math.floor(kind * LEAVES.length)](forkRand(item.rand), size);
  const [netRand, tearRand] = [forkRand(item.rand), forkRand(item.rand)];
  const px = 1 / size;
  const trace = () => (leaf.smooth || leaf.fan ? traceClosedPath(ctx, leaf.outline, leaf.smooth) : traceHollow(ctx, leaf.outline));
  ctx.save();
  ctx.translate(item.x, item.y);
  ctx.rotate(item.rotation + turn);
  ctx.scale(size, size);
  ctx.translate(0, 0.46);
  ctx.globalCompositeOperation = paint.blend;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fillStyle = paint.line;
  ctx.strokeStyle = paint.line;
  // Stalk
  strokeVeins(ctx, [{ path: curve([0, 0.004], [(stalkBend - 0.5) * 0.24, 0.3], (stalkBend - 0.5) * 0.4), from: 0.018, to: 0.026 }], px * 1.4);

  ctx.save();
  // Bites out of the rim and a few holes stay empty.
  const bites = size > 70 ? blobs(leaf, tear, holes, tearRand) : [];
  if (bites.length > 0) {
    ctx.beginPath();
    ctx.rect(-3, -3, 6, 6);
    for (const bite of bites) traceClosedPath(ctx, bite, false);
    ctx.clip('evenodd');
  }
  ctx.beginPath();
  trace();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = paint.film;
  ctx.fillRect(-2, -2, 4, 4);
  ctx.fillStyle = paint.line;
  if (!leaf.fan) {
    const cell = Math.max(px * mix(8.5, 6, detail), mix(0.06, 0.028, detail));
    ctx.lineCap = 'butt';
    strokeNet(ctx, leaf, cell, Math.max(cell * 3.2, 0.09), [px * mix(0.55, 0.75, clamp01(size / 400)), px * mix(0.9, 1.5, clamp01(size / 400))], netRand);
  }
  strokeVeins(ctx, leaf.side, px * 0.9);
  strokeVeins(ctx, leaf.main, px * 1.3);
  ctx.restore();
  ctx.lineWidth = Math.max(px * 1.1, 0.0065);
  ctx.beginPath();
  trace();
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

/** Ragged gaps: one or two on the rim of some leaves, and small ones inside. */
function blobs(leaf: Leaf, tear: number, holes: number, rand: Rand): Point[][] {
  const list: Point[][] = [];
  const random = forkRand(rand);
  const ragged = (x: number, y: number, r: number) => {
    const shape = blobPoints(random, { x, y, rx: r, points: 15, irregularity: 0.36 });
    list.push(shape);
  };
  const [where, big, second] = rolls(random, 3);
  const at = (t: number) => leaf.outline[Math.floor(t * leaf.outline.length) % leaf.outline.length];
  if (tear < 0.55) {
    const { x, y } = at(where);
    ragged(x, y, mix(0.09, 0.19, big));
  }
  if (tear < 0.2) {
    const { x, y } = at(where + 0.35 + second * 0.3);
    ragged(x, y, mix(0.06, 0.11, second));
  }
  for (let i = 0; i < Math.floor(holes * 3.4); i++) {
    const [px, py, r] = rolls(random, 3);
    ragged((px - 0.5) * leaf.wide * 0.9, -0.2 - py * 0.5, mix(0.014, 0.034, r));
  }
  return list;
}

// scheme-mode: semantic — every foreground tints some leaves, strengthened where it is close to the background
export const leafVeinSkeletons: PatternGenerator = {
  name: 'leaf-vein-skeletons',
  displayName: 'Leaf Vein Skeletons',
  description:
    'Dried leaves worn down to their veins lie over one another like fine lace: maple, oak, ginkgo, fig, magnolia and bodhi, with nets of tiny cells and torn edges. Autumn, botanical, skeleton leaf, pressed.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const veinDetail = getParam(options, paramDefs, 'veinDetail');
    const overlap = getParam(options, paramDefs, 'overlap');
    // The big leaves stay large enough to be drawn, or a small picture would end up empty.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), (Math.min(width, height) * 0.3) / 17.6);

    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const darkness = (color: string) => contrastRatio(color, '#000000');
    /** Push a colour away from the paper, on the side where it already lies when there is room. */
    const clear = (color: string, ratio: number) => {
      const own = darkness(color) > darkness(bg) ? pale : ink;
      const end = contrastRatio(bg, own) >= 1.9 ? own : own === pale ? ink : pale;
      let result = color;
      for (let i = 0; i < 10 && contrastRatio(result, bg) < ratio; i++) result = end === ink ? darken(result, 0.84) : lerpColor(result, end, 0.16);
      return result;
    };
    const lines = fgColors.map((color) => clear(color, 2.6));
    const paintOf = (roll: number, faint: number, film: number): Paint => {
      const line = lerpColor(lines[Math.floor(roll * lines.length)], bg, faint);
      return { line, film: withAlpha(line, film), blend: paintBlend(line, bg) };
    };

    const layers = [
      { faint: 0.62, film: 0.16, scale: 1.12, tiers: [{ radius: 0.3, jitter: 0.12, fill: mix(0.45, 1, overlap) }] },
      {
        faint: 0,
        film: 0.13,
        scale: 1,
        tiers: [
          { radius: 0.3, jitter: 0.14 },
          { radius: 0.17, jitter: 0.18 },
          { radius: 0.08, jitter: 0.2, fill: 0.75 },
        ],
      },
    ];
    for (const { faint, film, scale, tiers } of layers) {
      const items = tossLayout(rand, { width, height, granularity, tiers, gap: mix(0.02, -0.075, overlap) });
      for (const item of items) {
        const [hue] = rolls(item.rand, 1);
        // Small leaves drop out, and so does the faint layer when it would only blur the picture.
        if (item.r < (faint ? 52 : 15)) continue;
        drawLeaf(ctx, item, item.r * 1.95 * scale * leafSize, paintOf(hue, faint, film), veinDetail);
      }
    }
  },
};
