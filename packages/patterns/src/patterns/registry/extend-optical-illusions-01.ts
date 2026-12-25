// extend-2 — optical-illusions +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { munkerWhiteBands } from '../munker-white-bands.js';
import { titchenerCircles } from '../titchener-circles.js';

export const extendOpticalIllusions01: PatternGenerator[] = [
  munkerWhiteBands,
  titchenerCircles,
];
