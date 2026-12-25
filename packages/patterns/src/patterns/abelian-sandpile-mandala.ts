import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { colorOffsetParam, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const SIN60 = Math.sqrt(3) / 2;

/**
 * Mean grains per cell of a STABILISED pile — an empirical constant of the
 * sandpile model that the toppling rule itself predicts nothing about. It is
 * what turns a target radius into a grain budget: N = density x area(R). The
 * square lattice settles near 2.125; the triangular lattice (threshold 6,
 * heights 0..5) packs denser. Both only SIZE the run — the settled pile is
 * re-measured and scaled to the canvas afterwards, so an imprecise value costs
 * nothing but a little lattice slack.
 */
const SQUARE_DENSITY = 2.125;
const HEX_DENSITY = 3.2;

/** Drawn cell size in px at granularity 1 — sets how fine the mandala reads. */
const BASE_CELL_PX = 3;
/**
 * Lattice resolution floor. The per-lattice ceiling (`maxCells`) is what bounds
 * the whole simulation: topple work grows as R^3, so it is the only knob that
 * can make a render slow.
 */
const MIN_CELLS = 24;
/**
 * Lattice slack around the target pile radius. A pile that reaches the border
 * spills grains off-grid and loses the radial symmetry that is the whole point.
 */
const LATTICE_MARGIN = 1.22;
/**
 * Mandatory workload cap (pgen#4172). The pile is self-limiting — the abelian fixed
 * point always exists and is always reached — but this ceiling guarantees a
 * render can never hang on a mis-sized grain budget. One sweep drains the
 * current unstable frontier once; a pile of radius R settles in O(R) sweeps, so
 * even the largest lattice here finishes in a few hundred.
 */
const MAX_TOPPLE_SWEEPS = 20000;

const LAYOUT_CENTER = 0;
const LAYOUT_SCATTER = 1;

const LATTICE_HEX = 1;

/**
 * A lattice the automaton can run on: how many grains a cell holds before it
 * topples, where those grains go, and how cell coordinates map to the plane.
 */
interface Lattice {
  /** Grains a cell holds before toppling; also the number of tones (0..threshold-1). */
  readonly threshold: number;
  /** Flat [dq, dr, ...] neighbour offsets — one topple sends a grain to each. */
  readonly neighbors: Int32Array;
  /** Basis mapping cell (q, r) to plane (x, y). */
  readonly ex: readonly [number, number];
  readonly ey: readonly [number, number];
  readonly density: number;
  /** Cells inside radius R, for turning a target radius into a grain budget. */
  readonly cellsWithin: (r: number) => number;
  /**
   * Resolution ceiling, tuned so the worst-case render stays around a second.
   * The triangular lattice gets a lower one: it needs more grains per cell of
   * radius AND spends half again as long on each topple, so the same lattice
   * width costs it roughly 2.5x.
   */
  readonly maxCells: number;
}

const SQUARE_LATTICE: Lattice = {
  threshold: 4,
  neighbors: new Int32Array([1, 0, -1, 0, 0, 1, 0, -1]),
  ex: [1, 0],
  ey: [0, 1],
  density: SQUARE_DENSITY,
  cellsWithin: (r) => Math.PI * r * r,
  maxCells: 240,
};

/**
 * Triangular lattice in axial coordinates: six neighbours, threshold six. Drawn
 * on the sheared basis, so each cell is a rhombus and the pile settles into a
 * six-fold mandala instead of a four-fold one.
 */
const HEX_LATTICE: Lattice = {
  threshold: 6,
  neighbors: new Int32Array([1, 0, -1, 0, 0, 1, 0, -1, 1, -1, -1, 1]),
  ex: [1, 0],
  ey: [0.5, SIN60],
  density: HEX_DENSITY,
  // Axial hex ball of radius r holds 3r^2 + 3r + 1 cells.
  cellsWithin: (r) => 3 * r * r + 3 * r + 1,
  maxCells: 170,
};

const paramDefs: ParamDef[] = [
  {
    key: 'pileSpread',
    label: 'Pile Spread',
    type: 'slider',
    // Floored well above "small": every seed should read as a mandala, not as a
    // token adrift in the field. Past 1 the pile bleeds off the edges.
    min: 0.8,
    max: 1.35,
    step: 0.05,
    defaultValue: 1,
  },
  {
    key: 'seedLayout',
    label: 'Seed Layout',
    type: 'select',
    options: [
      { value: LAYOUT_CENTER, label: 'Single Center' },
      { value: LAYOUT_SCATTER, label: 'Scattered' },
      { value: 2, label: 'Ring' },
    ],
    defaultValue: LAYOUT_CENTER,
  },
  {
    key: 'seedCount',
    label: 'Seed Count',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'lattice',
    label: 'Lattice',
    type: 'select',
    options: [
      { value: 0, label: 'Square (4-neighbour)' },
      { value: LATTICE_HEX, label: 'Triangular (6-neighbour)' },
    ],
    defaultValue: 0,
  },
  {
    key: 'rotationDeg',
    label: 'Rotation',
    type: 'slider',
    min: 0,
    max: 90,
    step: 1,
    defaultValue: 0,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Abelian Sandpile — pour a huge pile of grains onto one cell of a lattice and
 * let it topple to rest.
 *
 * Every cell holding `threshold` grains or more gives one grain to each of its
 * neighbours. That is the entire rule, and it predicts nothing about the
 * picture: the stable state is a roughly circular mandala shattered into crisp
 * triangular and rhombic domains, seamed by dead-straight roads radiating from
 * the drop point, growing more self-similar the more grains fall.
 *
 * Rendered at its FIXED POINT rather than as a time trace, so only the four
 * (square) or six (triangular) sub-threshold heights survive as tones.
 *
 * The automaton is abelian — the fixed point is independent of the order cells
 * are toppled in — which is what lets the queue topple `d` times at once and
 * makes the output byte-stable for free.
 */
// scheme-mode: indexed — bg is height 0; each surviving height takes one fg slot
export const abelianSandpileMandala: PatternGenerator = {
  name: 'abelian-sandpile-mandala',
  displayName: 'Abelian Sandpile',
  description:
    'Grains poured on one cell topple to rest, settling into a four-tone fractal mandala of triangular domains seamed by straight radial roads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { fgColors } = setupPatternRender(ctx, options);

    const pileSpread = getParam(options, paramDefs, 'pileSpread');
    const seedLayout = Math.round(getParam(options, paramDefs, 'seedLayout'));
    const seedCount = Math.round(getParam(options, paramDefs, 'seedCount'));
    const latticeKind = Math.round(getParam(options, paramDefs, 'lattice'));
    const rotationDeg = getParam(options, paramDefs, 'rotationDeg');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const lattice = latticeKind === LATTICE_HEX ? HEX_LATTICE : SQUARE_LATTICE;
    const { threshold, neighbors } = lattice;
    const minDim = Math.min(width, height);

    // Granularity is the lattice-resolution knob: it scales the drawn cell size,
    // so a coarse setting simulates fewer, larger cells across the same disk.
    const cellsAcross = Math.min(
      lattice.maxCells,
      Math.max(MIN_CELLS, Math.round(minDim / (BASE_CELL_PX * granularity))),
    );
    const pileRadius = cellsAcross / 2;
    const latDim = Math.ceil(2 * pileRadius * LATTICE_MARGIN) + 3;
    const latCenter = Math.floor(latDim / 2);
    const cellCount = latDim * latDim;

    // One jitter pair per seed slot, drawn unconditionally in fixed slot order,
    // so changing the layout re-reads the same PRNG stream instead of shifting it.
    const jitter: number[] = [];
    for (let s = 0; s < seedCount; s++) jitter.push(rand(), rand());

    const activeSeeds = seedLayout === LAYOUT_CENTER ? 1 : seedCount;
    // Split the budget across the drop points, so k piles of radius R/sqrt(k)
    // centred on a circle of radius R(1 - 1/sqrt(k)) interpenetrate and their
    // union still spans R.
    const grainsPerSeed = Math.round(
      (lattice.density * lattice.cellsWithin(pileRadius)) / activeSeeds,
    );
    const seedSpread = pileRadius * (1 - 1 / Math.sqrt(activeSeeds));

    const grid = new Int32Array(cellCount);
    for (let s = 0; s < activeSeeds; s++) {
      const ja = jitter[s * 2];
      const jb = jitter[s * 2 + 1];
      let angle: number;
      let radius: number;
      if (seedLayout === LAYOUT_SCATTER) {
        angle = ja * TAU;
        // sqrt keeps scattered drops uniform over the disk rather than clumped.
        radius = Math.sqrt(jb) * seedSpread;
      } else {
        angle = (s / activeSeeds) * TAU + (ja - 0.5) * 0.3;
        radius = seedSpread;
      }
      const q = latCenter + Math.round(Math.cos(angle) * radius);
      const r = latCenter + Math.round(Math.sin(angle) * radius);
      grid[r * latDim + q] += grainsPerSeed;
    }

    stabilize(grid, latDim, threshold, neighbors);

    const [exX, exY] = lattice.ex;
    const [eyX, eyY] = lattice.ey;

    // Measure the settled pile rather than trusting the density estimate, so it
    // always lands on the canvas at the intended size.
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let occupied = 0;
    for (let r = 0; r < latDim; r++) {
      for (let q = 0; q < latDim; q++) {
        if (grid[r * latDim + q] === 0) continue;
        occupied++;
        const lx = q * exX + r * eyX;
        const ly = q * exY + r * eyY;
        if (lx < minX) minX = lx;
        if (lx > maxX) maxX = lx;
        if (ly < minY) minY = ly;
        if (ly > maxY) maxY = ly;
      }
    }
    if (occupied === 0) return;

    const scale = (pileSpread * minDim) / Math.max(maxX - minX + 1, maxY - minY + 1);

    // One tone per surviving height (1..threshold-1); height 0 is the background.
    // With enough palette colours, assign one per height — the concept's
    // palette-to-height mapping. When there are too few — the two-colour render
    // sweep leaves a SINGLE fg colour, which would collapse all four/six tones
    // into one and blank the whole mandala — synthesise a value ramp from the
    // base colour instead, so the domains stay legible by lightness, not hue.
    const toneCount = threshold - 1;
    const tones: string[] = [];
    if (fgColors.length >= toneCount) {
      for (let h = 1; h < threshold; h++) {
        tones.push(fgColors[(colorOffset + h - 1) % fgColors.length]);
      }
    } else {
      const base = fgColors[colorOffset % fgColors.length];
      const lo = darken(base, 0.4);
      const hi = lighten(base, 0.55);
      for (let h = 0; h < toneCount; h++) {
        tones.push(lerpColor(lo, hi, toneCount === 1 ? 1 : h / (toneCount - 1)));
      }
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.translate(-(minX + maxX + 1) / 2, -(minY + maxY + 1) / 2);
    ctx.transform(exX, exY, eyX, eyY, 0, 0);

    // Cells now draw in lattice coordinates. Merge equal-height runs along a row
    // into one rect so the large domains stay seam-free, and overlap by half a
    // device pixel so anti-aliasing cannot hairline the joins between rows.
    const eps = 0.5 / scale;
    for (let r = 0; r < latDim; r++) {
      const row = r * latDim;
      let runStart = 0;
      let runHeight = 0;
      for (let q = 0; q <= latDim; q++) {
        // -1 at q === latDim flushes the row's final run.
        const h = q < latDim ? grid[row + q] : -1;
        if (h === runHeight) continue;
        // runHeight < threshold on every stabilised pile, so the upper bound is a
        // no-op here; it only guards the theoretical case where the topple-sweep
        // cap leaves a cell unstable, keeping the tone index in range.
        if (runHeight > 0 && runHeight < threshold) {
          ctx.fillStyle = tones[runHeight - 1];
          ctx.fillRect(runStart, r, q - runStart + eps, 1 + eps);
        }
        runHeight = h;
        runStart = q;
      }
    }
    ctx.restore();
  },
};

/**
 * Topple the lattice to its abelian fixed point.
 *
 * Cells that reach the threshold sit in a FIFO work queue, so only the unstable
 * frontier is ever touched. Because the automaton is abelian, an unstable cell
 * can discharge all of its pending topples in one visit — `d = h / threshold` —
 * which collapses the enormous initial drop into a handful of visits.
 *
 * Grains pushed off the edge of the lattice vanish.
 */
function stabilize(
  grid: Int32Array,
  latDim: number,
  threshold: number,
  neighbors: Int32Array,
): void {
  const cellCount = latDim * latDim;
  // One slot per cell plus one free slot: `queued` admits each cell at most
  // once, so the ring can never overrun.
  const capacity = cellCount + 1;
  const queue = new Int32Array(capacity);
  const queued = new Uint8Array(cellCount);
  const nCount = neighbors.length;
  let head = 0;
  let tail = 0;

  for (let i = 0; i < cellCount; i++) {
    if (grid[i] >= threshold) {
      queued[i] = 1;
      queue[tail] = i;
      tail = tail + 1 === capacity ? 0 : tail + 1;
    }
  }

  let sweeps = 0;
  // End of the current frontier: when `head` reaches it, one sweep has drained.
  let frontier = tail;
  // The enqueue is written out inline rather than factored into a helper: it
  // runs tens of millions of times per render and the call dominated the loop.
  while (head !== tail && sweeps < MAX_TOPPLE_SWEEPS) {
    const i = queue[head];
    head = head + 1 === capacity ? 0 : head + 1;
    queued[i] = 0;

    const h = grid[i];
    if (h >= threshold) {
      const d = (h / threshold) | 0;
      // Leaves h mod threshold behind — provably stable, so i never re-queues
      // itself; only a neighbour's grains can make it unstable again.
      grid[i] = h - d * threshold;
      const q = i % latDim;
      const r = (i / latDim) | 0;
      for (let n = 0; n < nCount; n += 2) {
        const nq = q + neighbors[n];
        const nr = r + neighbors[n + 1];
        if (nq < 0 || nq >= latDim || nr < 0 || nr >= latDim) continue;
        const j = nr * latDim + nq;
        const hj = grid[j] + d;
        grid[j] = hj;
        if (hj >= threshold && queued[j] === 0) {
          queued[j] = 1;
          queue[tail] = j;
          tail = tail + 1 === capacity ? 0 : tail + 1;
        }
      }
    }

    if (head === frontier) {
      sweeps++;
      frontier = tail;
    }
  }
}
