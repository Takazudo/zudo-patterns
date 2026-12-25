import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { hyperbolicDiskLattice } from '../hyperbolic-disk-lattice.js';
import { aztecDiamondShuffle } from '../aztec-diamond-shuffle.js';

export const extendStatic20A1: PatternGenerator[] = [
  hyperbolicDiskLattice,
  aztecDiamondShuffle,
];
