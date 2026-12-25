import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 8,
    max: 32,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'braidProbability',
    label: 'Braid Probability',
    min: 0,
    max: 0.65,
    step: 0.05,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'peelRounds',
    label: 'Peel Rounds',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'solutionEmphasis',
    label: 'Solution Emphasis',
    min: 0.8,
    max: 3.5,
    step: 0.1,
    defaultValue: 2.2,
  },
];

const NORTH = 1;
const EAST = 2;
const SOUTH = 4;
const WEST = 8;

const DIRECTIONS = [
  { dx: 0, dy: -1, bit: NORTH, opposite: SOUTH },
  { dx: 1, dy: 0, bit: EAST, opposite: WEST },
  { dx: 0, dy: 1, bit: SOUTH, opposite: NORTH },
  { dx: -1, dy: 0, bit: WEST, opposite: EAST },
] as const;

export interface PruningMazeModel {
  cols: number;
  rows: number;
  openings: Uint8Array;
  solution: Uint8Array;
  peelGeneration: Int16Array;
  edgeCount: number;
  braidedEdges: number;
  solutionLength: number;
  peeledCount: number;
  maxPeelGeneration: number;
}

function degree(mask: number): number {
  let value = mask;
  let count = 0;
  while (value > 0) {
    count += value & 1;
    value >>= 1;
  }
  return count;
}

export function buildPruningMazeModel(
  colsInput: number,
  rowsInput: number,
  rand: () => number,
  braidProbabilityInput: number,
  peelRoundsInput: number,
): PruningMazeModel {
  const cols = Math.max(2, Math.min(180, Math.round(colsInput)));
  const rows = Math.max(2, Math.min(180, Math.round(rowsInput)));
  const count = cols * rows;
  const braidProbability = Math.max(0, Math.min(0.65, braidProbabilityInput));
  const peelRounds = Math.max(1, Math.min(32, Math.round(peelRoundsInput)));
  const openings = new Uint8Array(count);
  const visited = new Uint8Array(count);
  const stack = new Int32Array(count);
  let stackSize = 1;
  const start = Math.floor(rand() * count);
  stack[0] = start;
  visited[start] = 1;
  let edgeCount = 0;

  while (stackSize > 0) {
    const current = stack[stackSize - 1];
    const x = current % cols;
    const y = Math.floor(current / cols);
    const candidates: number[] = [];
    for (let d = 0; d < DIRECTIONS.length; d++) {
      const direction = DIRECTIONS[d];
      const nx = x + direction.dx;
      const ny = y + direction.dy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
      const next = ny * cols + nx;
      if (visited[next] === 0) candidates.push(d);
    }
    const choiceRoll = rand();
    if (candidates.length === 0) {
      stackSize--;
      continue;
    }
    const directionIndex = candidates[Math.floor(choiceRoll * candidates.length)];
    const direction = DIRECTIONS[directionIndex];
    const next = (y + direction.dy) * cols + x + direction.dx;
    openings[current] |= direction.bit;
    openings[next] |= direction.opposite;
    visited[next] = 1;
    stack[stackSize++] = next;
    edgeCount++;
  }

  let braidedEdges = 0;
  for (let index = 0; index < count; index++) {
    const braidRoll = rand();
    const choiceRoll = rand();
    if (degree(openings[index]) !== 1 || braidRoll >= braidProbability) continue;
    const x = index % cols;
    const y = Math.floor(index / cols);
    const closed: number[] = [];
    for (let d = 0; d < DIRECTIONS.length; d++) {
      const direction = DIRECTIONS[d];
      const nx = x + direction.dx;
      const ny = y + direction.dy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
      if ((openings[index] & direction.bit) === 0) closed.push(d);
    }
    if (closed.length === 0) continue;
    const direction = DIRECTIONS[closed[Math.floor(choiceRoll * closed.length)]];
    const next = (y + direction.dy) * cols + x + direction.dx;
    openings[index] |= direction.bit;
    openings[next] |= direction.opposite;
    edgeCount++;
    braidedEdges++;
  }

  const parent = new Int32Array(count);
  parent.fill(-1);
  const bfs = new Int32Array(count);
  let head = 0;
  let tail = 1;
  bfs[0] = 0;
  parent[0] = 0;
  while (head < tail && parent[count - 1] === -1) {
    const current = bfs[head++];
    const x = current % cols;
    const y = Math.floor(current / cols);
    for (const direction of DIRECTIONS) {
      if ((openings[current] & direction.bit) === 0) continue;
      const next = (y + direction.dy) * cols + x + direction.dx;
      if (parent[next] !== -1) continue;
      parent[next] = current;
      bfs[tail++] = next;
    }
  }

  const solution = new Uint8Array(count);
  let cursor = count - 1;
  let solutionLength = 0;
  while (cursor !== 0 && cursor !== -1) {
    solution[cursor] = 1;
    solutionLength++;
    cursor = parent[cursor];
  }
  solution[0] = 1;
  solutionLength++;

  const remainingDegree = new Uint8Array(count);
  const peelGeneration = new Int16Array(count);
  peelGeneration.fill(-1);
  const queue = new Int32Array(count);
  head = 0;
  tail = 0;
  for (let index = 0; index < count; index++) {
    remainingDegree[index] = degree(openings[index]);
    if (solution[index] === 0 && remainingDegree[index] <= 1) queue[tail++] = index;
  }

  let peeledCount = 0;
  let maxPeelGeneration = -1;
  while (head < tail) {
    const current = queue[head++];
    if (peelGeneration[current] !== -1 || solution[current] !== 0) continue;
    let generation = 0;
    const x = current % cols;
    const y = Math.floor(current / cols);
    for (const direction of DIRECTIONS) {
      if ((openings[current] & direction.bit) === 0) continue;
      const next = (y + direction.dy) * cols + x + direction.dx;
      if (peelGeneration[next] >= 0) generation = Math.max(generation, peelGeneration[next] + 1);
    }
    if (generation >= peelRounds) continue;
    peelGeneration[current] = generation;
    peeledCount++;
    maxPeelGeneration = Math.max(maxPeelGeneration, generation);
    for (const direction of DIRECTIONS) {
      if ((openings[current] & direction.bit) === 0) continue;
      const next = (y + direction.dy) * cols + x + direction.dx;
      if (peelGeneration[next] !== -1 || solution[next] !== 0) continue;
      if (remainingDegree[next] > 0) remainingDegree[next]--;
      if (remainingDegree[next] <= 1) queue[tail++] = next;
    }
  }

  return {
    cols,
    rows,
    openings,
    solution,
    peelGeneration,
    edgeCount,
    braidedEdges,
    solutionLength,
    peeledCount,
    maxPeelGeneration,
  };
}

/**
 * Dead-end pruning maze — a DFS maze whose cul-de-sacs retain their iterative
 * erosion generation while the surviving entrance-to-exit spine stays bold.
 */
// scheme-mode: indexed — wall, erosion generations and solution spine use ordered foreground roles
export const deadEndPruningMaze: PatternGenerator = {
  name: 'dead-end-pruning-maze',
  displayName: 'Dead-End Pruning Maze',
  description: 'A perfect maze annotated with successive dead-end erosion generations and its surviving solution spine',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const braidProbability = getParam(options, paramDefs, 'braidProbability');
    const peelRounds = getParam(options, paramDefs, 'peelRounds');
    const solutionEmphasis = getParam(options, paramDefs, 'solutionEmphasis');
    const shortCells = Math.max(4, Math.min(180, Math.round(cellCount * granularity)));
    const cell = Math.min(width, height) / shortCells;
    const cols = Math.max(2, Math.min(180, Math.ceil(width / cell) + 2));
    const rows = Math.max(2, Math.min(180, Math.ceil(height / cell) + 2));
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const originX = ox - cell;
    const originY = oy - cell;
    const model = buildPruningMazeModel(cols, rows, rand, braidProbability, peelRounds);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const branchWidth = Math.max(1, cell * 0.22);
    for (let index = 0; index < model.openings.length; index++) {
      const generation = model.peelGeneration[index];
      if (generation < 0) continue;
      const x = index % cols;
      const y = Math.floor(index / cols);
      const cx = originX + (x + 0.5) * cell;
      const cy = originY + (y + 0.5) * cell;
      ctx.strokeStyle = fgColors[generation % fgColors.length];
      ctx.lineWidth = branchWidth;
      ctx.globalAlpha = 0.38 + 0.48 * ((generation + 1) / Math.max(1, peelRounds));
      ctx.beginPath();
      for (const direction of DIRECTIONS) {
        if ((model.openings[index] & direction.bit) === 0) continue;
        const next = (y + direction.dy) * cols + x + direction.dx;
        const nextGeneration = model.peelGeneration[next];
        if (nextGeneration < 0 && model.solution[next] === 0) continue;
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + direction.dx * cell, cy + direction.dy * cell);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    ctx.strokeStyle = fgColors[1 % fgColors.length];
    ctx.lineWidth = Math.max(branchWidth * 1.15, cell * 0.16 * solutionEmphasis);
    ctx.beginPath();
    for (let index = 0; index < model.openings.length; index++) {
      if (model.solution[index] === 0) continue;
      const x = index % cols;
      const y = Math.floor(index / cols);
      const cx = originX + (x + 0.5) * cell;
      const cy = originY + (y + 0.5) * cell;
      for (const direction of DIRECTIONS) {
        if ((model.openings[index] & direction.bit) === 0) continue;
        const next = (y + direction.dy) * cols + x + direction.dx;
        if (next <= index || model.solution[next] === 0) continue;
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + direction.dx * cell, cy + direction.dy * cell);
      }
    }
    ctx.stroke();

    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(0.8, cell * 0.08);
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let index = 0; index < model.openings.length; index++) {
      const x = index % cols;
      const y = Math.floor(index / cols);
      const px = originX + x * cell;
      const py = originY + y * cell;
      const mask = model.openings[index];
      if ((mask & NORTH) === 0) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
      if ((mask & WEST) === 0) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
      if (x === cols - 1 && (mask & EAST) === 0) {
        ctx.moveTo(px + cell, py); ctx.lineTo(px + cell, py + cell);
      }
      if (y === rows - 1 && (mask & SOUTH) === 0) {
        ctx.moveTo(px, py + cell); ctx.lineTo(px + cell, py + cell);
      }
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  },
};
