import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chevronStackedRows } from '../chevron-stacked-rows.js';
import { zigzagLineBands } from '../zigzag-line-bands.js';
import { herringboneZigzagWeave } from '../herringbone-zigzag-weave.js';
import { chevronArrowGrid } from '../chevron-arrow-grid.js';
import { zigzagRibbonStripes } from '../zigzag-ribbon-stripes.js';
import { nestedChevronVees } from '../nested-chevron-vees.js';
import { sawtoothEdgeBands } from '../sawtooth-edge-bands.js';
import { chevronBrickOffset } from '../chevron-brick-offset.js';
import { zigzagLatticeNet } from '../zigzag-lattice-net.js';
import { doubleChevronColumns } from '../double-chevron-columns.js';
import { flameStitchBargello } from '../flame-stitch-bargello.js';
import { zigzagDotTrail } from '../zigzag-dot-trail.js';

/**
 * basic-137 — zigzag-chevron +12 (static). Twelve new static zigzag & chevron
 * patterns (pgen#2934): chevron stacked rows, zigzag line bands, herringbone zigzag
 * weave, chevron arrow grid, zigzag ribbon stripes, nested chevron vees,
 * sawtooth edge bands, chevron brick offset, zigzag lattice net, double chevron
 * columns, flame stitch bargello, and zigzag dot trail.
 */
export const basic137: PatternGenerator[] = [
  chevronStackedRows,
  zigzagLineBands,
  herringboneZigzagWeave,
  chevronArrowGrid,
  zigzagRibbonStripes,
  nestedChevronVees,
  sawtoothEdgeBands,
  chevronBrickOffset,
  zigzagLatticeNet,
  doubleChevronColumns,
  flameStitchBargello,
  zigzagDotTrail,
];
