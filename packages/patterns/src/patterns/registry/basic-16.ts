import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cafeWall } from '../cafe-wall.js';
import { bulgeGrid } from '../bulge-grid.js';
import { spiralVortex } from '../spiral-vortex.js';
import { twistedColumns } from '../twisted-columns.js';
import { concentricIllusion } from '../concentric-illusion.js';
import { peripheralDrift } from '../peripheral-drift.js';
import { nestedFrames } from '../nested-frames.js';
import { wavyChecker } from '../wavy-checker.js';
import { radialZigzag } from '../radial-zigzag.js';
import { fraserSpiral } from '../fraser-spiral.js';

// NOTE: rotating-squares and checker-warp were moved out of this static op-art
// batch — both are now animated GLSL patterns (rotating-squares from pgen#2521,
// checker-warp from pgen#2558/pgen#2522) registered directly in patterns/index.ts.
export const basic16: PatternGenerator[] = [
  cafeWall,
  bulgeGrid,
  spiralVortex,
  twistedColumns,
  concentricIllusion,
  peripheralDrift,
  nestedFrames,
  wavyChecker,
  radialZigzag,
  fraserSpiral,
];
