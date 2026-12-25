import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { fractalTreeBranchSway } from '../fractal-tree-branch-sway.js';
import { kochSnowflakeDrawOn } from '../koch-snowflake-draw-on.js';
import { recursiveSquareZoomBreathe } from '../recursive-square-zoom-breathe.js';
import { sierpinskiDepthColorCycle } from '../sierpinski-depth-color-cycle.js';
import { lsystemPlantUnfold } from '../lsystem-plant-unfold.js';
import { dragonCurveUnfurl } from '../dragon-curve-unfurl.js';
import { hTreeLimbPulse } from '../h-tree-limb-pulse.js';
import { cantorCascadeMarch } from '../cantor-cascade-march.js';
import { vicsekCrossRecursionSpin } from '../vicsek-cross-recursion-spin.js';
import { pythagorasTreeGrowOn } from '../pythagoras-tree-grow-on.js';

// Batch 79 — Fractals & L-Systems family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic79: PatternGenerator[] = [
  fractalTreeBranchSway,
  kochSnowflakeDrawOn,
  recursiveSquareZoomBreathe,
  sierpinskiDepthColorCycle,
  lsystemPlantUnfold,
  dragonCurveUnfurl,
  hTreeLimbPulse,
  cantorCascadeMarch,
  vicsekCrossRecursionSpin,
  pythagorasTreeGrowOn,
];
