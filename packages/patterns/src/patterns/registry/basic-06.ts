import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { diamondGrid } from '../diamond-grid.js';
import { diamondLattice } from '../diamond-lattice.js';
import { diamondsNested } from '../diamonds-nested.js';
import { diamondsOffset } from '../diamonds-offset.js';
import { diamondDot } from '../diamond-dot.js';
import { lozengeRows } from '../lozenge-rows.js';
import { cubeIllusion } from '../cube-illusion.js';
import { diamondStripes } from '../diamond-stripes.js';

export const basic06: PatternGenerator[] = [
  diamondGrid,
  diamondLattice,
  diamondsNested,
  diamondsOffset,
  diamondDot,
  lozengeRows,
  cubeIllusion,
  diamondStripes,
];
