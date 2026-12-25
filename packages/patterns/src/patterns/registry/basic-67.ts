import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { gridScanLine } from '../grid-scan-line.js';
import { breathingGrid } from '../breathing-grid.js';
import { pulsingIntersections } from '../pulsing-intersections.js';
import { latticeWave } from '../lattice-wave.js';
import { gridShimmer } from '../grid-shimmer.js';
import { gridDrawOn } from '../grid-draw-on.js';
import { latticeColorCycle } from '../lattice-color-cycle.js';
import { flowingSeams } from '../flowing-seams.js';
import { marchingLattice } from '../marching-lattice.js';
import { gridSweepFade } from '../grid-sweep-fade.js';

// Batch 67 — Grids & Lattices family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic67: PatternGenerator[] = [
  gridScanLine,
  breathingGrid,
  pulsingIntersections,
  latticeWave,
  gridShimmer,
  gridDrawOn,
  latticeColorCycle,
  flowingSeams,
  marchingLattice,
  gridSweepFade,
];
