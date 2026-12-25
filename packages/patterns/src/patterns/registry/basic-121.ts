import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { strataStack } from '../strata-stack.js';
import { depthDriftDots } from '../depth-drift-dots.js';
import { layeredShiftGrid } from '../layered-shift-grid.js';
import { echelonBars } from '../echelon-bars.js';
import { parallaxCurtain } from '../parallax-curtain.js';

// Batch 121 — Parallax 3D static pack (epic pgen#2900): Stacked Parallax Layers.
export const basic121: PatternGenerator[] = [
  strataStack,
  depthDriftDots,
  layeredShiftGrid,
  echelonBars,
  parallaxCurtain,
];
