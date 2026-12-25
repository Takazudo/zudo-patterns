// Batch 260 — crosses-stars-icons +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 216 (orig 139))
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { plusSignGridField } from '../plus-sign-grid-field.js';
import { greekCrossTilingBlock } from '../greek-cross-tiling-block.js';
import { fivePointStarLattice } from '../five-point-star-lattice.js';
import { asteriskSpokeField } from '../asterisk-spoke-field.js';
import { snowflakeMotifGrid } from '../snowflake-motif-grid.js';
import { quatrefoilCloverTiling } from '../quatrefoil-clover-tiling.js';
import { sparkleScatterGlint } from '../sparkle-scatter-glint.js';
import { fourPointStarWeave } from '../four-point-star-weave.js';
import { swissCrossBlockGrid } from '../swiss-cross-block-grid.js';
import { heartIconGridStack } from '../heart-icon-grid-stack.js';
import { starburstIconRosette } from '../starburst-icon-rosette.js';
import { crossPlusCheckerTiling } from '../cross-plus-checker-tiling.js';

export const basic260: PatternGenerator[] = [
  plusSignGridField,
  greekCrossTilingBlock,
  fivePointStarLattice,
  asteriskSpokeField,
  snowflakeMotifGrid,
  quatrefoilCloverTiling,
  sparkleScatterGlint,
  fourPointStarWeave,
  swissCrossBlockGrid,
  heartIconGridStack,
  starburstIconRosette,
  crossPlusCheckerTiling,
];
