// extend-2 (grids-lattices) — +2 static patterns
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { warpedBulgeLattice } from '../warped-bulge-lattice.js';
import { rotatedOverlayLattice } from '../rotated-overlay-lattice.js';

export const extendGridsLattices01: PatternGenerator[] = [
  warpedBulgeLattice,
  rotatedOverlayLattice,
];
