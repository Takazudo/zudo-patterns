import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { tartanOvercheckTranslucent } from '../tartan-overcheck-translucent.js';
import { irregularGinghamJitterGrid } from '../irregular-gingham-jitter-grid.js';

// extend-2 (checks-plaids) — 2 new STATIC patterns for the Checks & Plaids family.
export const extendChecksPlaids01: PatternGenerator[] = [
  tartanOvercheckTranslucent,
  irregularGinghamJitterGrid,
];
