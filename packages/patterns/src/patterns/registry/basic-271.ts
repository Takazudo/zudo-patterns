// Batch 271 — triangles-diamonds +6 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { concentricTriangleBands } from '../concentric-triangle-bands.js';
import { diamondCrossHatchLattice } from '../diamond-cross-hatch-lattice.js';
import { trianglePennantRows } from '../triangle-pennant-rows.js';
import { diamondPinwheelCluster } from '../diamond-pinwheel-cluster.js';
import { interlockingTriangleChevrons } from '../interlocking-triangle-chevrons.js';
import { floatingDiamondConfetti } from '../floating-diamond-confetti.js';

export const basic271: PatternGenerator[] = [
  concentricTriangleBands,
  diamondCrossHatchLattice,
  trianglePennantRows,
  diamondPinwheelCluster,
  interlockingTriangleChevrons,
  floatingDiamondConfetti,
];
