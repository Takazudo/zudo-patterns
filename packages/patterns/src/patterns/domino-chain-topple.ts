import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curve', label: 'Track Curve', min: 0.2, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'topple', label: 'Toppled Share', min: 0.2, max: 0.85, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** The camera looks down at this angle: ground depth and height both shrink. */
const DEPTH = 0.62;
const RISE = 0.785;
/** Where the shadow of a point lands, per unit of height. */
const SHADOW_X = 0.5;
const SHADOW_Y = 0.12;

type Ctx = CanvasRenderingContext2D;
type Vec = readonly [number, number, number];

interface Tile {
  /** Foot of the edge it tips over, on the ground. */
  x: number;
  y: number;
  /** Direction of the fall. */
  dx: number;
  dy: number;
  /** 0 stands upright, a quarter turn lies flat. */
  tilt: number;
  size: number;
  color: string;
  pips: readonly [number, number];
}

const PIPS: readonly (readonly (readonly [number, number])[])[] = [
  [],
  [[0, 0]],
  [[-1, -1], [1, 1]],
  [[-1, -1], [0, 0], [1, 1]],
  [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
  [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
];

/** Shares of a tile's height. */
const WIDE = 0.52;
const THICK = 0.17;
const SPACING = 0.5;

const project = ([x, y, z]: Vec): [number, number] => [x, y * DEPTH - z * RISE];

/** A point of a tile: `a` along the fall (0 is the front face), `b` across, `c` up. */
function corner(tile: Tile, a: number, b: number, c: number): Vec {
  const cos = Math.cos(tile.tilt);
  const sin = Math.sin(tile.tilt);
  const along = (a * cos + c * sin) * tile.size;
  const up = (c * cos - a * sin) * tile.size;
  const across = b * tile.size;
  return [tile.x + tile.dx * along - tile.dy * across, tile.y + tile.dy * along + tile.dx * across, up];
}

function hull(points: [number, number][]): [number, number][] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list: [number, number][]) => {
    const chain: [number, number][] = [];
    for (const p of list) {
      while (chain.length > 1) {
        const [a, b] = [chain[chain.length - 2], chain[chain.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        chain.pop();
      }
      chain.push(p);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

function polygon(ctx: Ctx, points: readonly (readonly [number, number])[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

function traceShadow(ctx: Ctx, tile: Tile) {
  const points: [number, number][] = [];
  for (const a of [-THICK, 0]) {
    for (const b of [-WIDE / 2, WIDE / 2]) {
      for (const c of [0, 1]) {
        const [x, y, z] = corner(tile, a, b, c);
        points.push([x + z * SHADOW_X, (y + z * SHADOW_Y) * DEPTH]);
      }
    }
  }
  polygon(ctx, hull(points));
}

function drawTile(ctx: Ctx, tile: Tile, bg: string, pip: string) {
  const { dx, dy, tilt, size, color } = tile;
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  const half = WIDE / 2;
  // Which way each face looks, and its corners in drawing order.
  const faces: { normal: Vec; corners: Vec[]; pips: boolean }[] = [
    { normal: [dx * cos, dy * cos, -sin], pips: true, corners: [corner(tile, 0, -half, 1), corner(tile, 0, half, 1), corner(tile, 0, half, 0), corner(tile, 0, -half, 0)] },
    { normal: [-dx * cos, -dy * cos, sin], pips: true, corners: [corner(tile, -THICK, half, 1), corner(tile, -THICK, -half, 1), corner(tile, -THICK, -half, 0), corner(tile, -THICK, half, 0)] },
    { normal: [dx * sin, dy * sin, cos], pips: false, corners: [corner(tile, -THICK, -half, 1), corner(tile, -THICK, half, 1), corner(tile, 0, half, 1), corner(tile, 0, -half, 1)] },
    { normal: [-dx * sin, -dy * sin, -cos], pips: false, corners: [corner(tile, -THICK, -half, 0), corner(tile, -THICK, half, 0), corner(tile, 0, half, 0), corner(tile, 0, -half, 0)] },
    { normal: [-dy, dx, 0], pips: false, corners: [corner(tile, -THICK, half, 1), corner(tile, 0, half, 1), corner(tile, 0, half, 0), corner(tile, -THICK, half, 0)] },
    { normal: [dy, -dx, 0], pips: false, corners: [corner(tile, -THICK, -half, 1), corner(tile, 0, -half, 1), corner(tile, 0, -half, 0), corner(tile, -THICK, -half, 0)] },
  ];
  ctx.lineJoin = 'round';
  // A gap all round, so tiles of one colour stay apart.
  const outline = hull([...faces[0].corners, ...faces[1].corners].map(project));
  ctx.beginPath();
  polygon(ctx, outline);
  ctx.strokeStyle = bg;
  ctx.lineWidth = size * 0.07;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  for (const { normal, corners, pips } of faces) {
    if (normal[1] * RISE + normal[2] * DEPTH <= 0.001) continue;
    const light = normal[0] * -0.55 + normal[1] * 0.25 + normal[2] * 0.8;
    ctx.beginPath();
    polygon(ctx, corners.map(project));
    ctx.fillStyle = pips ? (light > -0.15 ? color : darken(color, 0.88)) : light > 0.45 ? lighten(color, 0.38) : darken(color, 0.62);
    ctx.fill();
    ctx.strokeStyle = bg;
    ctx.lineWidth = size * 0.022;
    ctx.stroke();
    if (!pips) continue;
    const [p, q, , s] = corners.map(project);
    ctx.save();
    ctx.transform((q[0] - p[0]) / WIDE, (q[1] - p[1]) / WIDE, s[0] - p[0], s[1] - p[1], p[0], p[1]);
    ctx.fillStyle = pip;
    ctx.beginPath();
    ctx.rect(WIDE * 0.14, 0.488, WIDE * 0.72, 0.024);
    tile.pips.forEach((count, part) => {
      for (const [u, v] of PIPS[count]) {
        const cx = WIDE / 2 + u * 0.135;
        const cy = 0.25 + part * 0.5 + v * 0.135;
        ctx.moveTo(cx + 0.052, cy);
        ctx.arc(cx, cy, 0.052, 0, TAU);
      }
    });
    ctx.fill();
    ctx.restore();
  }
}

/** A domino lying on its back among the tracks, face up. */
function lyingTile(x: number, y: number, angle: number, size: number, color: string, pips: readonly [number, number]): Tile {
  return { x, y, dx: Math.cos(angle), dy: Math.sin(angle), tilt: Math.PI / 2, size, color, pips };
}

// scheme-mode: semantic — bg table and pips, shaded foreground colours for tiles
export const dominoChainTopple: PatternGenerator = {
  name: 'domino-chain-topple',
  displayName: 'Domino Chain Topple',
  description:
    'Rows of dominoes on winding tracks, caught in the middle of falling: some still stand, some tilt onto the next one and the rest lie toppled, with pips and shadows. Chain reaction, game.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const curve = getParam(options, paramDefs, 'curve');
    const topple = getParam(options, paramDefs, 'topple');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const scene = forkRand(rand);
    const places = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const reach = Math.hypot(reachX, reachY / DEPTH) + 0.5;

    // Every track follows the same meander, one behind the other, so they never cross.
    const turn = (scene() - 0.5) * 0.9;
    const mirror = scene() < 0.5 ? -1 : 1;
    const wave = 2 + scene() * 0.7;
    const shiftX = (scene() - 0.5) * wave;
    const shiftY = (scene() - 0.5) * 0.6;
    const [cosT, sinT] = [Math.cos(turn), Math.sin(turn)];
    const toGround = (x: number, y: number): [number, number] => [(x * cosT - y * sinT) * mirror, x * sinT + y * cosT];

    const inView = (x: number, y: number) => Math.abs(x) < reachX + 0.45 && Math.abs(y * DEPTH - 0.1) < reachY + 0.45;
    const tiles: (Tile & { chain: number; step: number })[] = [];
    const spine: [number, number][] = [];
    const rowGap = 0.56;
    const rows = Math.ceil(reach / rowGap) + 2;

    for (let row = -rows; row <= rows; row++) {
      const own = places(row, 0);
      const forward = own() < 0.5 ? 1 : -1;
      const offset = own();
      const hero = (((row % 2) + 2) % 2) === 0;
      const size = (hero ? 0.27 : 0.165) * tileSize;
      const gap = size * SPACING;
      const chainLength = hero ? 19 : 26;
      const ds = 0.02;
      // Walk the meander from the middle outwards, once to each side.
      for (const side of [1, -1]) {
        let [x, y] = [shiftX, row * rowGap + shiftY];
        let s = 0;
        for (let i = side > 0 ? 0 : -1; Math.abs(x) < reach + 0.6 && Math.abs(i) < 6000; i += side) {
          const target = i * gap;
          while (side > 0 ? s < target : s > target) {
            const angle = curve * Math.sin((s / wave) * TAU + Math.PI / 2);
            const stepSize = Math.min(ds, Math.abs(target - s)) * side;
            x += Math.cos(angle) * stepSize;
            y += Math.sin(angle) * stepSize;
            s = Math.abs(target - s) <= ds ? target : s + stepSize;
          }
          const [gx, gy] = toGround(x, y);
          spine.push([gx, gy]);
          // Position inside its chain, counted in the direction of the fall.
          const index = i * forward + Math.floor(offset * chainLength);
          const chain = Math.floor(index / chainLength);
          const step = index - chain * chainLength;
          if (step === chainLength - 1 || !inView(gx, gy)) continue;
          const story = places(row, chain, 1);
          const [frontRoll, styleRoll, firstRoll, secondRoll] = [story(), story(), story(), story()];
          const front = Math.round((chainLength - 2) * Math.max(0.08, Math.min(0.95, topple + (frontRoll - 0.5) * 0.24)));
          let tilt = 0;
          // Each tile's top edge rests on the back of the next one.
          for (let k = front; k >= step; k--) tilt += Math.asin(Math.max(0, SPACING * Math.cos(tilt) - THICK));
          const angle = curve * Math.sin((s / wave) * TAU + Math.PI / 2);
          const [hx, hy] = toGround(Math.cos(angle) * forward, Math.sin(angle) * forward);
          const first = Math.floor(firstRoll * pool.length);
          const second = (first + 1 + Math.floor(secondRoll * Math.max(1, pool.length - 1))) % pool.length;
          const color =
            styleRoll < 0.34 ? pool[(first + step) % pool.length]
            : styleRoll < 0.67 ? pool[step % 2 ? first : second]
            : pool[Math.floor(step / 4) % 2 ? first : second];
          const roll = places(row, i, 2);
          tiles.push({
            x: gx, y: gy, dx: hx, dy: hy, tilt, size, color, chain: row * 4096 + chain, step,
            pips: [Math.floor(roll() * 7), Math.floor(roll() * 7)],
          });
        }
      }
    }

    // Spare tiles lie flat where no track passes.
    const spare: Tile[] = [];
    const cell = 0.3;
    const range = Math.ceil(reach / cell) + 1;
    const buckets = new Map<string, [number, number][]>();
    for (const point of spine) {
      const key = `${Math.floor(point[0] / cell)},${Math.floor(point[1] / cell)}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(point);
      else buckets.set(key, [point]);
    }
    for (let row = -range; row <= range; row++) {
      for (let col = -range; col <= range; col++) {
        const random = places(col, row, 3);
        const [jx, jy, angle, colorRoll, a, b, keep] = Array.from({ length: 7 }, random);
        const [x, y] = [(col + jx) * cell, (row + jy) * cell];
        if (!inView(x, y) || keep < 0.35) continue;
        const [bx, by] = [Math.floor(x / cell), Math.floor(y / cell)];
        let clear = Infinity;
        // Two cells to the front as well: a standing tile there would hide this one.
        for (let oy = -1; oy <= 2; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            for (const [px, py] of buckets.get(`${bx + ox},${by + oy}`) ?? []) clear = Math.min(clear, Math.hypot(px - x, py > y ? (py - y) * 0.55 : py - y));
          }
        }
        if (clear > 0.2 && spare.every((other) => Math.hypot(other.x - x, other.y - y) > 0.2)) {
          spare.push(lyingTile(x, y, angle * TAU, 0.12 * tileSize, pool[Math.floor(colorRoll * pool.length)], [Math.floor(a * 7), Math.floor(b * 7)]));
        }
      }
    }

    // Back to front. Two neighbours in a chain touch along the back of the front
    // one, and that plane tells which of them covers the other.
    tiles.sort((p, q) => p.y - q.y || p.x - q.x);
    const at = new Map(tiles.map((tile, i) => [`${tile.chain}:${tile.step}`, i]));
    const before: number[][] = tiles.map(() => []);
    const waiting = tiles.map(() => 0);
    const link = (first: number, then: number) => {
      before[first].push(then);
      waiting[then]++;
    };
    tiles.forEach((tile, i) => {
      const next = at.get(`${tile.chain}:${tile.step + 1}`);
      if (next === undefined) return;
      const other = tiles[next];
      const facing = -Math.cos(other.tilt) * other.dy * RISE + Math.sin(other.tilt) * DEPTH;
      if (facing > 0) link(next, i);
      else link(i, next);
    });
    const order: number[] = [];
    const done = tiles.map(() => false);
    const visit = (i: number) => {
      // Release a tile once everything behind it in its own chain is drawn.
      const queue = [i];
      while (queue.length > 0) {
        const current = queue.pop() as number;
        if (done[current] || waiting[current] > 0) continue;
        done[current] = true;
        order.push(current);
        for (const then of before[current]) {
          waiting[then]--;
          if (waiting[then] === 0 && tiles[then].y <= tiles[i].y) queue.push(then);
        }
      }
    };
    for (let pass = 0; pass < tiles.length && order.length < tiles.length; pass++) {
      const count = order.length;
      for (let i = 0; i < tiles.length; i++) if (!done[i] && waiting[i] === 0) visit(i);
      if (order.length === count) break;
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.translate(0, 0.06);
    ctx.fillStyle = lerpColor(bg, ink, 0.14);
    ctx.beginPath();
    for (const tile of [...spare, ...tiles]) traceShadow(ctx, tile);
    ctx.fill('nonzero');
    const pipOf = (color: string) => contrastingColor(color, [bg, ...withoutColor(pool, color)], 1.9);
    for (const tile of spare) drawTile(ctx, tile, bg, pipOf(tile.color));
    for (const i of order) drawTile(ctx, tiles[i], bg, pipOf(tiles[i].color));
    ctx.restore();
  },
};
