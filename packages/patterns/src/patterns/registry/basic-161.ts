import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { hilbertCurveWeave } from '../hilbert-curve-weave.js';
import { dragonFoldTiling } from '../dragon-fold-tiling.js';
import { gosperIslandMesh } from '../gosper-island-mesh.js';
import { sierpinskiCarpetLattice } from '../sierpinski-carpet-lattice.js';
import { kochEdgeFrieze } from '../koch-edge-frieze.js';
import { pythagorasOrchard } from '../pythagoras-orchard.js';
import { vicsekPlusWeave } from '../vicsek-plus-weave.js';
import { cantorGridDust } from '../cantor-grid-dust.js';
import { lsystemBushRows } from '../lsystem-bush-rows.js';
import { rule90TriangleField } from '../rule90-triangle-field.js';
import { levyCTessellation } from '../levy-c-tessellation.js';
import { sierpinskiArrowheadBands } from '../sierpinski-arrowhead-bands.js';

// Batch 161 — Generative +20 (epic pgen#2957): Fractals & L-Systems +12 (static).
export const basic161: PatternGenerator[] = [
  hilbertCurveWeave,
  dragonFoldTiling,
  gosperIslandMesh,
  sierpinskiCarpetLattice,
  kochEdgeFrieze,
  pythagorasOrchard,
  vicsekPlusWeave,
  cantorGridDust,
  lsystemBushRows,
  rule90TriangleField,
  levyCTessellation,
  sierpinskiArrowheadBands,
];
