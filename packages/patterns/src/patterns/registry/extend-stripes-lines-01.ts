// extend-2 — stripes-lines +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { interlacedRuleWeave } from '../interlaced-rule-weave.js';
import { frequencySweepLines } from '../frequency-sweep-lines.js';

export const extendStripesLines01: PatternGenerator[] = [
  interlacedRuleWeave,
  frequencySweepLines,
];
