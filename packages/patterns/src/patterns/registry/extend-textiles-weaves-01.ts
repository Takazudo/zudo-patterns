import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { tweedFleckWeave } from '../tweed-fleck-weave.js';
import { brocadeSupplementaryFloat } from '../brocade-supplementary-float.js';

// extend-2 (textiles-weaves) — +2 static woven-textile patterns
export const extendTextilesWeaves01: PatternGenerator[] = [
  tweedFleckWeave,
  brocadeSupplementaryFloat,
];
