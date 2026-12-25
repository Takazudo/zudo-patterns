import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, COLOR_OFFSET_OPTIONS } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 8, max: 28, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'netCount', label: 'Net Count', min: 4, max: 40, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'traceWidth', label: 'Trace Width', min: 0.08, max: 0.3, step: 0.02, defaultValue: 0.16 },
  {
    // rng-choice: copper trace color index from the fg pool.
    key: 'copperColorIndex',
    label: 'Copper Color',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
  {
    // rng-choice: pad color index from the fg pool.
    key: 'padColorIndex',
    label: 'Pad Color',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
  {
    // Pad outer radius as fraction of min cell dimension. hardcoded-const: was 0.34.
    key: 'padRadiusRatio',
    label: 'Pad Radius',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.34,
    advanced: true,
  },
  {
    // Via radius as fraction of min cell dimension. hardcoded-const: was 0.18.
    key: 'viaRadiusRatio',
    label: 'Via Radius',
    type: 'slider',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.18,
    advanced: true,
  },
  {
    // Via density divisor: viaCount = rows*cols / this. hardcoded-const: was 24.
    // Lower values = more vias.
    key: 'viaDensityDivisor',
    label: 'Via Density',
    type: 'slider',
    min: 8,
    max: 64,
    step: 4,
    defaultValue: 24,
    advanced: true,
  },
];

interface Cell {
  r: number;
  c: number;
}

/**
 * Circuit traces — PCB-style routed nets. Pads are seeded on a coarse grid;
 * nets are routed pad-to-pad with a bounded Lee/BFS maze search that prefers
 * straight runs (Manhattan, i.e. 90° turns) so the result reads as routed
 * copper. Traces are stroked with rounded joints; pads are filled circles with
 * an inner hole, plated vias are small ringed dots. The Lee search is bounded
 * to the grid cell count per net so the sweep terminates quickly at 64×64.
 */
// scheme-mode: semantic — bg as substrate; traces/pads from fg pool copper tones
export const circuitTraces: PatternGenerator = {
  name: 'circuit-traces',
  displayName: 'Circuit Traces',
  description: 'PCB-style routed copper traces with pads and vias on a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // gridDivisions is the granularity control (pgen#2114): more divisions = finer grid,
    // smaller cells/traces. Folds the former zoom factor (was baseDiv / zoom).
    const divisions = Math.max(4, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const netCount = Math.max(1, Math.round(getParam(options, paramDefs, 'netCount')));
    const traceWidthFrac = getParam(options, paramDefs, 'traceWidth');

    const cellW = width / divisions;
    const cellH = height / divisions;
    const rows = divisions;
    const cols = divisions;

    const cellToXY = (r: number, c: number): [number, number] => [
      (c + 0.5) * cellW,
      (r + 0.5) * cellH,
    ];

    const padRadiusRatio = getParam(options, paramDefs, 'padRadiusRatio');
    const viaRadiusRatio = getParam(options, paramDefs, 'viaRadiusRatio');
    const viaDensityDivisor = Math.max(1, getParam(options, paramDefs, 'viaDensityDivisor'));

    // Copper tones from the fg pool — seed-randomized via select params.
    const copperIdx = Math.round(getParam(options, paramDefs, 'copperColorIndex')) % fgColors.length;
    const padIdx = Math.round(getParam(options, paramDefs, 'padColorIndex')) % fgColors.length;
    const copper = fgColors[copperIdx];
    const padColor = fgColors[padIdx];
    const traceW = Math.max(0.8, Math.min(cellW, cellH) * traceWidthFrac);

    // Occupancy grid — cells already taken by a routed trace become obstacles
    // for subsequent nets (so traces avoid overlapping, like real routing).
    const occupied: boolean[][] = Array.from({ length: rows }, () => new Array<boolean>(cols).fill(false));

    // Pick distinct endpoint cells for each net.
    const usedEndpoints = new Set<number>();
    const pads: Cell[] = [];

    const pickFreeCell = (): Cell | null => {
      for (let tries = 0; tries < 12; tries++) {
        const r = Math.floor(rand() * rows);
        const c = Math.floor(rand() * cols);
        const key = r * cols + c;
        if (!usedEndpoints.has(key)) {
          usedEndpoints.add(key);
          return { r, c };
        }
      }
      return null;
    };

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Route each net with a bounded BFS (Lee algorithm). The visited budget is
    // capped at rows*cols (the whole grid once) so the inner search is O(area)
    // per net and the whole sweep stays linear in canvas area.
    for (let n = 0; n < netCount; n++) {
      const a = pickFreeCell();
      const b = pickFreeCell();
      if (!a || !b) continue;
      if (a.r === b.r && a.c === b.c) continue;

      const path = leeRoute(a, b, rows, cols, occupied);
      if (path && path.length > 1) {
        // Mark path cells as occupied (endpoints stay routable as pads).
        for (const cell of path) occupied[cell.r][cell.c] = true;

        // Stroke the trace as a rounded polyline through cell centers.
        ctx.strokeStyle = copper;
        ctx.lineWidth = traceW;
        ctx.beginPath();
        const [sx, sy] = cellToXY(path[0].r, path[0].c);
        ctx.moveTo(sx, sy);
        for (let i = 1; i < path.length; i++) {
          const [x, y] = cellToXY(path[i].r, path[i].c);
          ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Endpoints get pads; record both for via/pad drawing.
        pads.push(path[0], path[path.length - 1]);
      } else {
        // Unroutable: still place the endpoints as isolated pads so the net
        // contributes something (keeps output non-empty / busy).
        pads.push(a, b);
      }
    }

    // Draw pads on top of traces: an outer disc + a drilled hole.
    const padR = Math.max(1.5, Math.min(cellW, cellH) * padRadiusRatio);
    for (const pad of pads) {
      const [x, y] = cellToXY(pad.r, pad.c);
      ctx.fillStyle = padColor;
      ctx.beginPath();
      ctx.arc(x, y, padR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = darken(bg, 0.15);
      ctx.beginPath();
      ctx.arc(x, y, padR * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }

    // Scatter a few plated vias (ringed dots) at free grid intersections.
    const viaCount = Math.max(2, Math.floor((rows * cols) / viaDensityDivisor));
    const viaR = Math.max(1, Math.min(cellW, cellH) * viaRadiusRatio);
    for (let i = 0; i < viaCount; i++) {
      const r = Math.floor(rand() * rows);
      const c = Math.floor(rand() * cols);
      const [x, y] = cellToXY(r, c);
      ctx.fillStyle = lighten(copper, 0.2);
      ctx.beginPath();
      ctx.arc(x, y, viaR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = darken(bg, 0.1);
      ctx.beginPath();
      ctx.arc(x, y, viaR * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

/**
 * Bounded Lee (BFS) maze routing between two grid cells using 4-connected
 * Manhattan moves (yields 90° turns). Returns the cell path or null when no
 * route exists within the grid. Visited set is capped at the grid area, so the
 * search is O(rows*cols) worst case.
 */
function leeRoute(
  start: Cell,
  goal: Cell,
  rows: number,
  cols: number,
  occupied: boolean[][],
): Cell[] | null {
  const INF = -1;
  const dist = Array.from({ length: rows }, () => new Array<number>(cols).fill(INF));
  const queue: Cell[] = [{ r: start.r, c: start.c }];
  dist[start.r][start.c] = 0;
  let head = 0;
  const maxVisited = rows * cols;
  let visited = 0;

  // Move order biased toward the goal-ward axis first so routes stay straight.
  const dr = [-1, 1, 0, 0];
  const dc = [0, 0, -1, 1];

  while (head < queue.length && visited < maxVisited) {
    const cur = queue[head++];
    visited++;
    if (cur.r === goal.r && cur.c === goal.c) break;
    const d = dist[cur.r][cur.c];
    for (let k = 0; k < 4; k++) {
      const nr = cur.r + dr[k];
      const nc = cur.c + dc[k];
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      if (dist[nr][nc] !== INF) continue;
      // Obstacle cells are blocked, except the goal itself (it may be a pad).
      if (occupied[nr][nc] && !(nr === goal.r && nc === goal.c)) continue;
      dist[nr][nc] = d + 1;
      queue.push({ r: nr, c: nc });
    }
  }

  if (dist[goal.r][goal.c] === INF) return null;

  // Backtrace from goal to start by descending distance.
  const path: Cell[] = [];
  let cur: Cell = { r: goal.r, c: goal.c };
  const dr2 = [-1, 1, 0, 0];
  const dc2 = [0, 0, -1, 1];
  let guard = 0;
  const maxSteps = rows * cols + 1;
  while (!(cur.r === start.r && cur.c === start.c) && guard++ < maxSteps) {
    path.push(cur);
    const d = dist[cur.r][cur.c];
    let moved = false;
    for (let k = 0; k < 4; k++) {
      const nr = cur.r + dr2[k];
      const nc = cur.c + dc2[k];
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      if (dist[nr][nc] === d - 1) {
        cur = { r: nr, c: nc };
        moved = true;
        break;
      }
    }
    if (!moved) return null;
  }
  path.push(start);
  path.reverse();
  return path;
}
