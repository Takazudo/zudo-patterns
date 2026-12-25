// extend-2 — zigzag-chevron +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { concentricChevronRings } from '../concentric-chevron-rings.js';
import { interleavedFrequencyChevrons } from '../interleaved-frequency-chevrons.js';

export const extendZigzagChevron01: PatternGenerator[] = [
  concentricChevronRings,
  interleavedFrequencyChevrons,
];
