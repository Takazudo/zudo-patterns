import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { mullionedWindowpane } from '../mullioned-windowpane.js';
import { engineerGraphGrid } from '../engineer-graph-grid.js';
import { obliqueLatticeMesh } from '../oblique-lattice-mesh.js';
import { crosshatchDoubleWeave } from '../crosshatch-double-weave.js';
import { dottedNodeLattice } from '../dotted-node-lattice.js';
import { dashedRuleGrid } from '../dashed-rule-grid.js';
import { ledgerRuledLines } from '../ledger-ruled-lines.js';
import { radialPolarGrid } from '../radial-polar-grid.js';
import { logarithmicMeshGrid } from '../logarithmic-mesh-grid.js';
import { nestedFrameLattice } from '../nested-frame-lattice.js';
import { isometricAxisGrid } from '../isometric-axis-grid.js';
import { bigridOverlayWeave } from '../bigrid-overlay-weave.js';

// Batch 134 — Grids & Lattices +12 (static), epic pgen#2941: square/graph grids,
// windowpane, diagonal/oblique grids, crosshatch/double-hatch, dotted & dashed
// grids, ruled lines, polar/log grids, nested lattices.
export const basic134: PatternGenerator[] = [
  mullionedWindowpane,
  engineerGraphGrid,
  obliqueLatticeMesh,
  crosshatchDoubleWeave,
  dottedNodeLattice,
  dashedRuleGrid,
  ledgerRuledLines,
  radialPolarGrid,
  logarithmicMeshGrid,
  nestedFrameLattice,
  isometricAxisGrid,
  bigridOverlayWeave,
];
