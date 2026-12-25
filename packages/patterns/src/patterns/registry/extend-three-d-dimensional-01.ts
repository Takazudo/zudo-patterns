// extend-2 (three-d-dimensional) — +2 static patterns
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { embossedRingTiles } from '../embossed-ring-tiles.js';
import { extrudedCrossLattice } from '../extruded-cross-lattice.js';

export const extendThreeDDimensional01: PatternGenerator[] = [
  embossedRingTiles,
  extrudedCrossLattice,
];
