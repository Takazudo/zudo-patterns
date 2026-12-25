import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { crystalLattice } from '../crystal-lattice.js';
import { cleavagePlanes } from '../cleavage-planes.js';
import { twinCrystal } from '../twin-crystal.js';
import { geodeBands } from '../geode-bands.js';
import { dendriticManganese } from '../dendritic-manganese.js';
import { pyriteCubes } from '../pyrite-cubes.js';
import { quartzDruse } from '../quartz-druse.js';
import { snowflakeCrystal } from '../snowflake-crystal.js';
import { basaltColumns } from '../basalt-columns.js';
import { mineralVein } from '../mineral-vein.js';

// Batch 52 — Crystallography & minerals (epic pgen#2659, Pattern Pack 200). Filled by the batch-52 impl task.
export const basic52: PatternGenerator[] = [
  crystalLattice,
  cleavagePlanes,
  twinCrystal,
  geodeBands,
  dendriticManganese,
  pyriteCubes,
  quartzDruse,
  snowflakeCrystal,
  basaltColumns,
  mineralVein,
];
