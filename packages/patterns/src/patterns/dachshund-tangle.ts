import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bodyWidth', label: 'Body Width', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loopiness', label: 'Loopiness', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'coatMix', label: 'Coat Mix (plain to dressed up)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/**
 * The tangle is solved once on a tile that repeats in both directions. The tile is
 * wider than a normal canvas, and each repeat gets its own coats.
 * Sizes are shares of the canvas's short side.
 */
const COLS = 4;
const ROWS = 5;
const TILE_X = COLS * 0.64;
const TILE_Y = ROWS * 0.45;
const CANDIDATES = 14;
const MOVES = 5;
const STEP = 0.0185;
const NECK = 9;
type Ctx = CanvasRenderingContext2D;
type Coat = 'plain' | 'tan' | 'spotted' | 'jumper';

interface Body {
  id: number;
  /** Index of the last sample. The neck takes up the last few. */
  last: number;
  /** Body line from the rump (sample 0) to the top of the neck. */
  x: Float64Array;
  y: Float64Array;
  nx: Float64Array;
  ny: Float64Array;
  w: Float64Array;
  /** 1 faces right, -1 faces left. The belly lies on the side `facing` of the normal. */
  facing: 1 | -1;
  thick: number;
  headTilt: number;
  box: [number, number, number, number];
}

interface Dog extends Body {
  coat: Coat;
  colors: { base: string; second: string; knit: string; stripe: string; collar: string; line: string; nose: string; gap: string };
  rand: Rand;
}

interface Move {
  loop: boolean;
  way: number;
  bend: number;
  steps: number;
}

/** Soft S-bends and full loops. Each one ends with the dog upright again. */
function planMoves(random: Rand, loopiness: number, thick: number): Move[] {
  let way = random() < 0.5 ? -1 : 1;
  let loops = 0;
  return Array.from({ length: MOVES }, (_, i) => {
    const [loopPick, bendPick, sizePick] = [random(), random(), random()];
    const loop = loopPick < loopiness * 0.6 && i > 0 && i < MOVES - 1 && loops < 2;
    if (loop) loops++;
    way = -way;
    return {
      loop,
      way,
      bend: (0.7 + bendPick * 0.6) * (0.65 + loopiness * 0.75),
      steps: Math.round((loop ? thick * (8.4 + sizePick * 2.6) : 0.34 + sizePick * 0.16) / STEP),
    };
  });
}

function growBody(id: number, headX: number, headY: number, facing: 1 | -1, thick: number, loopiness: number, random: Rand): Body {
  const moves = planMoves(random, loopiness, thick);
  const tilt = (random() - 0.5) * 0.5;
  const nod = (random() - 0.5) * 0.3;
  // Heading of the body, counted from the chest backwards.
  const turns = [0];
  for (const { loop, way, bend, steps } of moves) {
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ramp = t - (Math.sin(t * TAU) * 0.45) / TAU;
      turns.push(loop ? way * TAU * ramp : way * bend * Math.sin(t * Math.PI) ** 2);
    }
  }
  const body = turns.length - 1;
  const last = body + NECK;
  const list = () => new Float64Array(last + 1);
  const dog: Body = { id, last, x: list(), y: list(), nx: list(), ny: list(), w: list(), facing, thick, headTilt: tilt * 0.6 + nod, box: [0, 0, 0, 0] };
  const neckStep = (thick * 1.25) / NECK;
  const forward = (facing === 1 ? 0 : Math.PI) + tilt;
  const headingAt = (j: number) =>
    j <= body ? forward + turns[body - j] : forward - facing * Math.sin(((j - body) / NECK) * (Math.PI / 2));
  let x = headX;
  let y = headY;
  for (let j = last; j >= 0; j--) {
    const angle = headingAt(j);
    if (j < last) {
      const size = j >= body ? neckStep : STEP;
      const middle = (angle + headingAt(j + 1)) / 2;
      x -= Math.cos(middle) * size;
      y -= Math.sin(middle) * size;
    }
    dog.x[j] = x;
    dog.y[j] = y;
    dog.nx[j] = -Math.sin(angle);
    dog.ny[j] = Math.cos(angle);
    dog.w[j] = thick * (1 - 0.3 * Math.max(0, (j - body + 3) / (NECK + 3)));
  }
  dog.box = [Math.min(...dog.x), Math.min(...dog.y), Math.max(...dog.x), Math.max(...dog.y)];
  return dog;
}

/** Bins of a surface that wraps around at the tile's edges. */
class Torus {
  readonly cols: number;
  readonly rows: number;
  constructor(size: number) {
    this.cols = Math.ceil(TILE_X / size);
    this.rows = Math.ceil(TILE_Y / size);
  }
  col(x: number) {
    return Math.floor((x / TILE_X) * this.cols);
  }
  row(y: number) {
    return Math.floor((y / TILE_Y) * this.rows);
  }
  bin(col: number, row: number) {
    return (((row % this.rows) + this.rows) % this.rows) * this.cols + (((col % this.cols) + this.cols) % this.cols);
  }
}

const wrapped = (d: number, size: number) => d - size * Math.round(d / size);

/** Give every dog the route that fills empty ground best and keeps clear of other heads and paws. */
function tangle(random: Rand, bodyWidth: number, loopiness: number): Body[] {
  const map = new Torus(0.045);
  const covered = new Int16Array(map.cols * map.rows);
  const keepClear = new Int16Array(map.cols * map.rows).fill(-1);
  const shift = [random() * TILE_X, random() * TILE_Y];
  const sites = Array.from({ length: COLS * ROWS }, (_, i) => {
    const row = Math.floor(i / COLS);
    const x = shift[0] + ((i % COLS) + (row % 2) * 0.5 + (random() - 0.5) * 0.4) * (TILE_X / COLS);
    const y = shift[1] + (row + (random() - 0.5) * 0.4) * (TILE_Y / ROWS);
    const facing: 1 | -1 = random() < 0.5 ? 1 : -1;
    return { x, y, facing, thick: 0.1 * bodyWidth * (0.88 + random() * 0.26), random: forkRand(random) };
  });
  const markDisc = (x: number, y: number, r: number, value: number) => {
    const reach = Math.ceil(r / 0.045);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        if (Math.hypot(dx, dy) * 0.045 <= r) keepClear[map.bin(map.col(x) + dx, map.row(y) + dy)] = value;
      }
    }
  };
  sites.forEach(({ x, y, facing, thick }, i) => {
    markDisc(x + facing * thick * 0.7, y, thick * 1.15, i);
    markDisc(x - facing * thick * 0.7, y + thick * 1.4, thick * 0.5, i);
  });
  const options = sites.map(({ x, y, facing, thick, random: own }, i) =>
    Array.from({ length: CANDIDATES }, () => {
      const body = growBody(i, x, y, facing, thick, loopiness, own);
      const cells = new Set<number>();
      for (let j = 0; j <= body.last; j += 2) {
        for (const side of [-0.36, 0, 0.36]) {
          const offset = side * thick;
          cells.add(map.bin(map.col(body.x[j] + body.nx[j] * offset), map.row(body.y[j] + body.ny[j] * offset)));
        }
      }
      return { body, cells: [...cells] };
    }),
  );
  const chosen: { body: Body; cells: number[] }[] = [];
  for (let pass = 0; pass < 3; pass++) {
    options.forEach((routes, i) => {
      for (const cell of chosen[i]?.cells ?? []) covered[cell]--;
      let best = routes[0];
      let bestScore = -Infinity;
      for (const route of routes) {
        let score = 0;
        for (const cell of route.cells) {
          score += covered[cell] === 0 ? 1 : covered[cell] === 1 ? -0.25 : -1.4;
          if (keepClear[cell] >= 0 && keepClear[cell] !== i) score -= 1.6;
        }
        const { x, y, facing, thick } = route.body;
        const paws = keepClear[map.bin(map.col(x[5]), map.row(y[5] + thick * 0.8))];
        if (paws >= 0 && paws !== i) score -= 14;
        // A rump that lands upside down looks wrong.
        if (route.body.ny[5] * facing < 0.6) score -= 20;
        if (score > bestScore) {
          best = route;
          bestScore = score;
        }
      }
      chosen[i] = best;
      for (const cell of best.cells) covered[cell]++;
    });
  }
  return chosen.map(({ body }) => body);
}

interface Piece {
  dog: number;
  from: number;
  to: number;
  level: number;
}

/**
 * Cut the bodies into pieces, but only where nothing else touches them. Pieces can
 * then be stacked in any order: bodies weave over and under, and no crossing is interrupted.
 */
function cutPieces(random: Rand, bodies: readonly Body[], gap: number): Piece[] {
  const map = new Torus(0.12);
  const bins: number[][] = Array.from({ length: map.cols * map.rows }, () => []);
  bodies.forEach((body, d) => {
    for (let j = 0; j <= body.last; j++) bins[map.bin(map.col(body.x[j]), map.row(body.y[j]))].push(d * 512 + j);
  });
  const touches = (dog: number, j: number) => {
    const { x, y, w } = bodies[dog];
    const reach = w[j] / 2 + gap * 1.5;
    const cells = Math.ceil((reach + 0.08) / 0.12);
    for (let cy = -cells; cy <= cells; cy++) {
      for (let cx = -cells; cx <= cells; cx++) {
        for (const entry of bins[map.bin(map.col(x[j]) + cx, map.row(y[j]) + cy)]) {
          const other = entry >> 9;
          const k = entry & 511;
          if (other === dog && Math.abs(k - j) < 14) continue;
          const them = bodies[other];
          const distance = Math.hypot(wrapped(them.x[k] - x[j], TILE_X), wrapped(them.y[k] - y[j], TILE_Y));
          if (distance < reach + them.w[k] / 2) return true;
        }
      }
    }
    return false;
  };
  return bodies.flatMap((body, dog) => {
    const free = Array.from({ length: body.last + 1 }, (_, j) => !touches(dog, j));
    const cuts = [0];
    const chest = body.last - NECK - 9;
    for (let j = 9; j < chest; j++) {
      if (!free[j]) continue;
      let end = j;
      while (end < chest && free[end + 1]) end++;
      if (end - j >= 3) cuts.push((j + end) >> 1);
      j = end;
    }
    cuts.push(body.last);
    return cuts.slice(1).map((to, i) => ({
      dog,
      from: cuts[i],
      to,
      // Chests and rumps carry legs, so they lie on top.
      level: random() + (to === body.last ? 2 : cuts[i] === 0 ? 1 : 0),
    }));
  });
}

/** Point on the body: `side` is a share of the width, 0.5 at the belly, -0.5 at the back. */
function at(dog: Dog, j: number, side: number): [number, number] {
  const i = Math.max(0, Math.min(dog.last - 1, Math.floor(j)));
  const t = j - i;
  const mixed = (list: Float64Array) => list[i] + (list[i + 1] - list[i]) * t;
  const offset = side * mixed(dog.w) * dog.facing;
  return [mixed(dog.x) + mixed(dog.nx) * offset, mixed(dog.y) + mixed(dog.ny) * offset];
}

/** One long edge between two places on the body, as a smooth curve. */
function traceSide(ctx: Ctx, dog: Dog, from: number, to: number, side: number, begin: boolean) {
  const places = [from];
  if (to >= from) for (let j = Math.floor(from) + 1; j < to; j++) places.push(j);
  else for (let j = Math.ceil(from) - 1; j > to; j--) places.push(j);
  places.push(to);
  let [x, y] = at(dog, from, side);
  if (begin) ctx.moveTo(x, y);
  else ctx.lineTo(x, y);
  for (const place of places.slice(1)) {
    const [nextX, nextY] = at(dog, place, side);
    ctx.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
    [x, y] = [nextX, nextY];
  }
  ctx.lineTo(x, y);
}

function traceBand(ctx: Ctx, dog: Dog, from: number, to: number, side: number, otherSide: number) {
  traceSide(ctx, dog, from, to, side, true);
  traceSide(ctx, dog, to, from, otherSide, false);
  ctx.closePath();
}

/** A pair of short legs with paws that point forward. */
function drawLegs(ctx: Ctx, dog: Dog, sample: number, gap: number) {
  const { base, second, gap: bg } = dog.colors;
  const t = dog.thick;
  const tx = dog.ny[sample] * dog.facing;
  const ty = -dog.nx[sample] * dog.facing;
  const px = dog.nx[sample] * dog.facing;
  const py = dog.ny[sample] * dog.facing;
  const spot = (forward: number, down: number): [number, number] => [
    dog.x[sample] + tx * dog.facing * dog.facing * forward * t + px * down * t,
    dog.y[sample] + ty * dog.facing * dog.facing * forward * t + py * down * t,
  ];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const shift of [0.34, -0.2]) {
    const leg = () => {
      ctx.beginPath();
      ctx.moveTo(...spot(shift, 0.2));
      ctx.lineTo(...spot(shift + 0.02, 0.86));
      ctx.lineTo(...spot(shift + 0.2, 0.88));
    };
    leg();
    ctx.strokeStyle = bg;
    ctx.lineWidth = t * 0.34 + gap * 2;
    ctx.stroke();
    leg();
    ctx.strokeStyle = base;
    ctx.lineWidth = t * 0.34;
    ctx.stroke();
    if (dog.coat === 'tan') {
      ctx.beginPath();
      ctx.moveTo(...spot(shift + 0.02, 0.86));
      ctx.lineTo(...spot(shift + 0.2, 0.88));
      ctx.strokeStyle = second;
      ctx.stroke();
    }
  }
}

function drawTail(ctx: Ctx, dog: Dog, gap: number) {
  const t = dog.thick;
  const [x, y] = at(dog, 0, -0.2);
  const bx = -dog.ny[0];
  const by = dog.nx[0];
  const ux = -dog.nx[0] * dog.facing;
  const uy = -dog.ny[0] * dog.facing;
  const wag = 0.7 + dog.rand() * 0.5;
  const spot = (back: number, up: number): [number, number] => [x + (bx * back + ux * up) * t, y + (by * back + uy * up) * t];
  const tail = () => {
    ctx.beginPath();
    ctx.moveTo(...spot(-0.1, 0.26));
    ctx.quadraticCurveTo(...spot(0.72, 0.24), ...spot(1.08, 0.95 * wag));
    ctx.quadraticCurveTo(...spot(1.2, 1.06 * wag), ...spot(1.24, 0.88 * wag));
    ctx.quadraticCurveTo(...spot(0.95, -0.1), ...spot(-0.1, -0.24));
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  tail();
  ctx.strokeStyle = dog.colors.gap;
  ctx.lineWidth = gap * 2;
  ctx.stroke();
  ctx.fillStyle = dog.colors.base;
  ctx.fill();
}

function drawPiece(ctx: Ctx, dog: Dog, from: number, to: number, gap: number, detail: boolean) {
  if (from === 0) {
    drawTail(ctx, dog, gap);
    drawLegs(ctx, dog, 5, gap);
  }
  if (to === dog.last) drawLegs(ctx, dog, dog.last - NECK - 6, gap);
  // Short steps, so a loop can lie on the body it came from.
  for (let at = from; at < to; ) {
    const next = to - at < 24 ? to : at + 12;
    drawStretch(ctx, dog, at, next, gap, detail);
    at = next;
  }
}

function drawStretch(ctx: Ctx, dog: Dog, from: number, to: number, gap: number, detail: boolean) {
  const { base, second, collar, line, gap: bg } = dog.colors;
  const start = Math.max(0, from - 1);
  const end = Math.min(dog.last, to + 1);
  const body = dog.last - NECK;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = bg;
  ctx.lineWidth = gap * 2;
  ctx.beginPath();
  traceSide(ctx, dog, from, to, 0.5, true);
  traceSide(ctx, dog, from, to, -0.5, true);
  const rump = () => {
    const angle = Math.atan2(dog.ny[0], dog.nx[0]);
    ctx.moveTo(dog.x[0] + dog.nx[0] * dog.w[0] * 0.5, dog.y[0] + dog.ny[0] * dog.w[0] * 0.5);
    ctx.arc(dog.x[0], dog.y[0], dog.w[0] / 2, angle, angle + Math.PI);
  };
  if (from === 0) rump();
  ctx.stroke();

  const outline = (first: number) => {
    ctx.beginPath();
    traceBand(ctx, dog, first, end, 0.5, -0.5);
    if (from === 0) rump();
  };
  outline(Math.max(0, from - 0.4));
  ctx.fillStyle = base;
  ctx.fill();
  // The markings start a little earlier than the base colour, so no seam shows between two stretches.
  ctx.save();
  outline(start);
  ctx.clip();
  if (dog.coat === 'tan') {
    ctx.fillStyle = second;
    ctx.beginPath();
    traceBand(ctx, dog, start, end, 0.6, 0.18);
    if (from === 0) {
      const [x, y] = at(dog, 0, 0.18);
      const [bx, by] = [-dog.ny[0] * dog.facing * dog.facing, dog.nx[0]];
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + bx * 0.3 * dog.thick, y + by * 0.3 * dog.thick, ...at(dog, 0, 0.6));
    }
    ctx.fill();
  } else if (dog.coat === 'spotted') {
    const spots = createRandom(dog.id + 1);
    ctx.fillStyle = second;
    ctx.beginPath();
    for (let j = 2; j < body; j += 5) {
      const side = (spots() - 0.5) * 0.9;
      const r = dog.thick * (0.09 + spots() * 0.17);
      const stretch = 1 + spots() * 0.5;
      const turn = spots() * Math.PI;
      const [x, y] = at(dog, j + spots() * 2, side);
      if (j < start - 8 || j > end + 8) continue;
      ctx.moveTo(x + Math.cos(turn) * r * stretch, y + Math.sin(turn) * r * stretch);
      ctx.ellipse(x, y, r * stretch, r, turn, 0, TAU);
    }
    ctx.fill();
  } else if (dog.coat === 'jumper') {
    drawJumper(ctx, dog, start, end, detail);
  }
  // Haunch and shoulder.
  ctx.strokeStyle = line;
  ctx.lineWidth = dog.thick * 0.045;
  ctx.lineCap = 'round';
  if (from === 0) {
    ctx.beginPath();
    ctx.moveTo(...at(dog, 10, 0.3));
    ctx.quadraticCurveTo(...at(dog, 11, -0.22), ...at(dog, 5, -0.16));
    ctx.stroke();
  }
  if (to === dog.last) {
    ctx.fillStyle = collar;
    ctx.beginPath();
    traceBand(ctx, dog, body + 2, body + 5, 0.6, -0.6);
    ctx.fill();
  }
  ctx.restore();
}

/** A knitted jumper: ribbed cuffs, stripes across the body and rows of little stitches. */
function drawJumper(ctx: Ctx, dog: Dog, start: number, end: number, detail: boolean) {
  const { knit, stripe, gap: bg } = dog.colors;
  const first = 14;
  const last = dog.last - NECK - 15;
  if (Math.max(start, first) >= Math.min(end, last)) return;
  ctx.fillStyle = knit;
  ctx.beginPath();
  traceBand(ctx, dog, Math.max(start, first), Math.min(end, last), 0.6, -0.6);
  ctx.fill();
  const bands: number[] = [];
  for (let j = first + 7; j + 3 <= last - 6; j += 7) if (j + 7 >= start && j <= end) bands.push(j);
  ctx.fillStyle = stripe;
  ctx.beginPath();
  for (const j of bands) if (j + 3 >= start) traceBand(ctx, dog, Math.max(start, j), Math.min(end, j + 3), 0.6, -0.6);
  ctx.fill();
  if (detail) {
    ctx.strokeStyle = stripe;
    ctx.lineWidth = dog.thick * 0.045;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const j of bands) {
      if (j + 7 > last - 6) continue;
      for (let i = -2; i <= 2; i++) {
        ctx.moveTo(...at(dog, j + 4.3, i * 0.19 - 0.055));
        ctx.lineTo(...at(dog, j + 5.7, i * 0.19));
        ctx.lineTo(...at(dog, j + 4.3, i * 0.19 + 0.055));
      }
    }
    ctx.stroke();
  }
  ctx.strokeStyle = bg;
  ctx.lineCap = 'butt';
  ctx.lineWidth = dog.thick * 0.05;
  ctx.beginPath();
  for (const [edge, inner] of [[first, first + 4], [last, last - 4]]) {
    if (Math.max(edge, inner) < start || Math.min(edge, inner) > end) continue;
    ctx.moveTo(...at(dog, edge, 0.6));
    ctx.lineTo(...at(dog, edge, -0.6));
    for (let i = -3; i <= 3; i++) {
      ctx.moveTo(...at(dog, edge, i * 0.135));
      ctx.lineTo(...at(dog, inner, i * 0.135));
    }
  }
  ctx.stroke();
}

/** Head in profile, facing right. The unit is the body's width, the neck ends at (0, 0). */
function drawHead(ctx: Ctx, dog: Dog, gap: number) {
  const { base, second, collar, line, nose, gap: bg } = dog.colors;
  const random = forkRand(dog.rand);
  const [mood, tongue] = [random(), random()];
  const t = dog.thick * 1.08;
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.58, 0.2);
    ctx.bezierCurveTo(-0.72, -0.32, -0.4, -0.68, 0.04, -0.66);
    ctx.bezierCurveTo(0.42, -0.64, 0.58, -0.36, 0.95, -0.22);
    ctx.bezierCurveTo(1.22, -0.12, 1.48, -0.12, 1.66, -0.02);
    ctx.bezierCurveTo(1.86, 0.1, 1.82, 0.34, 1.6, 0.38);
    ctx.bezierCurveTo(1.2, 0.46, 0.8, 0.46, 0.42, 0.56);
    ctx.bezierCurveTo(0, 0.66, -0.48, 0.62, -0.58, 0.2);
    ctx.closePath();
  };
  ctx.save();
  ctx.translate(dog.x[dog.last], dog.y[dog.last]);
  ctx.scale(dog.facing * t, t);
  ctx.rotate(dog.headTilt);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (tongue < 0.3) {
    ctx.fillStyle = collar;
    ctx.strokeStyle = bg;
    ctx.lineWidth = (gap * 1.6) / t;
    ctx.beginPath();
    ctx.moveTo(1.12, 0.3);
    ctx.bezierCurveTo(1.1, 0.8, 1.42, 0.8, 1.42, 0.3);
    ctx.stroke();
    ctx.fill();
  }
  outline();
  ctx.strokeStyle = bg;
  ctx.lineWidth = (gap * 2) / t;
  ctx.stroke();
  ctx.fillStyle = base;
  ctx.fill();
  const marked = dog.coat === 'tan';
  if (marked) {
    ctx.save();
    ctx.clip();
    ctx.fillStyle = second;
    ctx.beginPath();
    ctx.moveTo(0.5, 0.7);
    ctx.bezierCurveTo(0.5, 0.2, 1.0, 0.06, 2, 0.1);
    ctx.lineTo(2, 0.8);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0.5, -0.42, 0.1, 0.075, 0.4, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  const mouth = marked ? contrastingColor(second, [line, base, bg], 1.8) : line;
  ctx.strokeStyle = mouth;
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  ctx.moveTo(1.6, 0.24);
  ctx.quadraticCurveTo(1.25, 0.34, 0.98, 0.24);
  ctx.quadraticCurveTo(0.9, 0.2, 0.9, 0.12);
  ctx.stroke();
  // Nose
  ctx.fillStyle = nose;
  ctx.beginPath();
  // A nose in the background colour stays inside the muzzle, or it would look bitten off.
  if (nose === bg) ctx.ellipse(1.56, 0.08, 0.13, 0.1, 0.3, 0, TAU);
  else ctx.ellipse(1.68, 0.02, 0.17, 0.14, 0.3, 0, TAU);
  ctx.fill();
  // Eye
  ctx.fillStyle = line;
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.075;
  ctx.beginPath();
  if (mood < 0.25) {
    ctx.arc(0.46, -0.22, 0.13, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  } else {
    ctx.arc(0.46, -0.16, 0.105, 0, TAU);
    ctx.fill();
  }
  // Ear
  ctx.beginPath();
  ctx.moveTo(0.1, -0.46);
  ctx.bezierCurveTo(-0.3, -0.66, -0.68, -0.2, -0.7, 0.32);
  ctx.bezierCurveTo(-0.72, 0.8, -0.5, 1.02, -0.26, 0.96);
  ctx.bezierCurveTo(0.06, 0.88, 0.12, 0.36, 0.12, 0.02);
  ctx.bezierCurveTo(0.12, -0.18, 0.18, -0.36, 0.1, -0.46);
  ctx.closePath();
  ctx.strokeStyle = bg;
  ctx.lineWidth = (gap * 1.7) / t;
  ctx.stroke();
  ctx.fillStyle = dog.coat === 'spotted' ? second : base;
  ctx.fill();
  ctx.restore();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const dachshundTangle: PatternGenerator = {
  name: 'dachshund-tangle',
  displayName: 'Dachshund Tangle',
  description:
    'Endlessly long sausage dogs wind, loop and cross over each other like a friendly knot, with floppy ears, short legs, collars, spots and striped knitted jumpers. Cute wiener dogs, pets.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bodyWidth = getParam(options, paramDefs, 'bodyWidth');
    const loopiness = getParam(options, paramDefs, 'loopiness');
    const coatMix = getParam(options, paramDefs, 'coatMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const gap = 0.0075;
    const layout = forkRand(rand);
    const place = forkPlaces(rand);
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));

    const dress = (body: Body, tileX: number, tileY: number): Dog => {
      const random = place(body.id, tileX, tileY);
      const [coatPick, coatKind, colorPick] = [random(), random(), random()];
      // Neighbours on the tile get different colours.
      const turn = (body.id % COLS) + Math.floor(body.id / COLS) * 3 + tileX * COLS + tileY * 2;
      const base = pool[((turn % pool.length) + pool.length) % pool.length];
      const others = pool.filter((color) => color !== base);
      const start = Math.floor(colorPick * Math.max(1, others.length));
      const rotated = [...others.slice(start), ...others.slice(0, start)];
      const tint = lerpColor(base, bg, 0.62);
      const coats: Coat[] = ['jumper', 'tan', 'spotted'];
      const knit = contrastingColor(base, [...rotated, tint, bg], 1.35);
      return {
        ...body,
        coat: coatPick < coatMix ? coats[Math.floor(coatKind * coats.length)] : 'plain',
        colors: {
          base,
          second: contrastingColor(base, [...rotated, tint], 1.5),
          knit,
          stripe: contrastingColor(knit, [...rotated.slice(1), base, bg], 1.5),
          collar: contrastingColor(base, [...rotated.slice(1), ...rotated, bg], 1.5),
          line: contrastingColor(base, [ink, bg, ...others], 2.6),
          nose: contrastingColor(base, [ink, ...others, bg], 1.8),
          gap: bg,
        },
        rand: random,
      };
    };

    const bodies = tangle(layout, bodyWidth, loopiness);
    const pieces = cutPieces(layout, bodies, gap);
    const edge = 0.3 * bodyWidth;
    const copies = bodies.map((body) => {
      const [left, top, right, bottom] = body.box;
      const found: { dog: Dog; x: number; y: number }[] = [];
      for (let ty = Math.ceil((-reachY - edge - bottom) / TILE_Y); top + ty * TILE_Y < reachY + edge; ty++) {
        for (let tx = Math.ceil((-reachX - edge - right) / TILE_X); left + tx * TILE_X < reachX + edge; tx++) {
          found.push({ dog: dress(body, tx, ty), x: tx * TILE_X, y: ty * TILE_Y });
        }
      }
      return found;
    });
    const detail = unit * 0.1 * bodyWidth > 22;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const drawAt = (x: number, y: number, draw: () => void) => {
      ctx.save();
      ctx.translate(x, y);
      draw();
      ctx.restore();
    };
    for (const { dog: index, from, to } of pieces.sort((a, b) => a.level - b.level)) {
      for (const { dog, x, y } of copies[index]) drawAt(x, y, () => drawPiece(ctx, dog, from, to, gap, detail));
    }
    for (const { dog, x, y } of copies.flat()) drawAt(x, y, () => drawHead(ctx, dog, gap));
    ctx.restore();
  },
};
