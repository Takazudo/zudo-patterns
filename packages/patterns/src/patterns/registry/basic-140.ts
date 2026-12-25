import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { plusCrossGrid } from '../plus-cross-grid.js';
import { fivePointStarField } from '../five-point-star-field.js';
import { greekCrossLattice } from '../greek-cross-lattice.js';
import { sparkleStarScatter } from '../sparkle-star-scatter.js';
import { nordicCrossRows } from '../nordic-cross-rows.js';
import { eightPointStarGrid } from '../eight-point-star-grid.js';
import { xCrossWeave } from '../x-cross-weave.js';
import { starburstTileGrid } from '../starburst-tile-grid.js';
import { swissCrossBlocks } from '../swiss-cross-blocks.js';
import { twinkleStarNet } from '../twinkle-star-net.js';
import { crossStitchDots } from '../cross-stitch-dots.js';
import { asteriskIconGrid } from '../asterisk-icon-grid.js';

/**
 * basic-140 — crosses-stars-icons +12 (static). Twelve new static crosses,
 * stars & icons patterns (pgen#2934): a plus cross grid, a five-point star field,
 * a Greek cross lattice, a sparkle star scatter, Nordic cross rows, an
 * eight-point star grid, an X cross weave, a starburst tile grid, Swiss cross
 * blocks, a twinkle star net, cross-stitch dots, and an asterisk icon grid.
 */
export const basic140: PatternGenerator[] = [
  plusCrossGrid,
  fivePointStarField,
  greekCrossLattice,
  sparkleStarScatter,
  nordicCrossRows,
  eightPointStarGrid,
  xCrossWeave,
  starburstTileGrid,
  swissCrossBlocks,
  twinkleStarNet,
  crossStitchDots,
  asteriskIconGrid,
];
