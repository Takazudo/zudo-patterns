import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { gridLineRelay } from '../grid-line-relay.js';
import { nodePulseGrid } from '../node-pulse-grid.js';
import { cellSweepHighlight } from '../cell-sweep-highlight.js';
import { warpingLattice } from '../warping-lattice.js';
import { dashMarchGrid } from '../dash-march-grid.js';
import { isometricDrift } from '../isometric-drift.js';
import { rowColorWave } from '../row-color-wave.js';
import { concentricSpinGrid } from '../concentric-spin-grid.js';
import { gridWeightBreathe } from '../grid-weight-breathe.js';

// Batch 99 — Grids & Lattices family ANIMATED parity-to-30 (basic-99). 9 animated patterns.
export const basic99: PatternGenerator[] = [
  gridLineRelay,
  nodePulseGrid,
  cellSweepHighlight,
  warpingLattice,
  dashMarchGrid,
  isometricDrift,
  rowColorWave,
  concentricSpinGrid,
  gridWeightBreathe,
];
