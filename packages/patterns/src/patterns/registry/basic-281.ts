// Batch 281 — optical-illusions +5 (animated)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { moireShiftGrid } from '../moire-shift-grid.js';
import { cafeWallBreathe } from '../cafe-wall-breathe.js';
import { opBulgeDrift } from '../op-bulge-drift.js';
import { peripheralDriftRotate } from '../peripheral-drift-rotate.js';
import { scintillatingGridPulse } from '../scintillating-grid-pulse.js';

export const basic281: PatternGenerator[] = [
  moireShiftGrid,
  cafeWallBreathe,
  opBulgeDrift,
  peripheralDriftRotate,
  scintillatingGridPulse,
];
