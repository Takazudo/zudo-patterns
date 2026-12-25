import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { plainWeaveGrid } from '../plain-weave-grid.js';
import { twillWeaveBias } from '../twill-weave-bias.js';
import { satinFloatWeave } from '../satin-float-weave.js';
import { cableKnitBraid } from '../cable-knit-braid.js';
import { ribKnitColumns } from '../rib-knit-columns.js';
import { garterKnitRidges } from '../garter-knit-ridges.js';
import { stockinetteStitchField } from '../stockinette-stitch-field.js';
import { corduroyWaleRidge } from '../corduroy-wale-ridge.js';
import { waffleWeaveCells } from '../waffle-weave-cells.js';
import { damaskMedallionWeave } from '../damask-medallion-weave.js';
import { ikatBlurWarp } from '../ikat-blur-warp.js';
import { wovenPatchworkBlocks } from '../woven-patchwork-blocks.js';

// Batch 159 — Structure +20 (epic pgen#2956): Textiles & Weaves +12 (static).
export const basic159: PatternGenerator[] = [
  plainWeaveGrid,
  twillWeaveBias,
  satinFloatWeave,
  cableKnitBraid,
  ribKnitColumns,
  garterKnitRidges,
  stockinetteStitchField,
  corduroyWaleRidge,
  waffleWeaveCells,
  damaskMedallionWeave,
  ikatBlurWarp,
  wovenPatchworkBlocks,
];
