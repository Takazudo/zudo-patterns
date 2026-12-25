// Batch 272 — grids-lattices +6 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { offsetBrickLatticeGrid } from '../offset-brick-lattice-grid.js';
import { diagonalCrosshatchGrid } from '../diagonal-crosshatch-grid.js';
import { nestedSquareRingLattice } from '../nested-square-ring-lattice.js';
import { dottedLineLatticeGrid } from '../dotted-line-lattice-grid.js';
import { latticeCellWindowGrid } from '../lattice-cell-window-grid.js';
import { interleavedDoubleGrid } from '../interleaved-double-grid.js';

export const basic272: PatternGenerator[] = [
  offsetBrickLatticeGrid,
  diagonalCrosshatchGrid,
  nestedSquareRingLattice,
  dottedLineLatticeGrid,
  latticeCellWindowGrid,
  interleavedDoubleGrid,
];
