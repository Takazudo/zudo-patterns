import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { dashedRingField } from '../dashed-ring-field.js';
import { concentricGradientDiscs } from '../concentric-gradient-discs.js';

export const extendCirclesRings01: PatternGenerator[] = [
  dashedRingField,
  concentricGradientDiscs,
];
