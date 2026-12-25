import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triangleHalfDropGrid } from '../triangle-half-drop-grid.js';
import { diamondLatticeNet } from '../diamond-lattice-net.js';
import { isocelesStackRows } from '../isoceles-stack-rows.js';
import { pinwheelTriangleTiles } from '../pinwheel-triangle-tiles.js';
import { nestedDiamondRings } from '../nested-diamond-rings.js';
import { triangleStripeWeave } from '../triangle-stripe-weave.js';
import { diamondSplitChecker } from '../diamond-split-checker.js';
import { equilateralTriGrid } from '../equilateral-tri-grid.js';
import { diamondTrellisGrid } from '../diamond-trellis-grid.js';
import { triangleFanBands } from '../triangle-fan-bands.js';
import { rhombusTessellationField } from '../rhombus-tessellation-field.js';
import { diamondDotLattice } from '../diamond-dot-lattice.js';

/**
 * basic-136 — triangles-diamonds +12 (static). Twelve new static triangles &
 * diamonds patterns (pgen#2934): half-drop triangle grid, diamond lattice net,
 * isosceles stack rows, pinwheel triangle tiles, nested diamond rings,
 * triangle stripe weave, diamond split checker, equilateral tri grid,
 * diamond trellis grid, triangle fan bands, rhombus tessellation field,
 * and diamond dot lattice.
 */
export const basic136: PatternGenerator[] = [
  triangleHalfDropGrid,
  diamondLatticeNet,
  isocelesStackRows,
  pinwheelTriangleTiles,
  nestedDiamondRings,
  triangleStripeWeave,
  diamondSplitChecker,
  equilateralTriGrid,
  diamondTrellisGrid,
  triangleFanBands,
  rhombusTessellationField,
  diamondDotLattice,
];
