import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { interlockingScaleImbrication } from '../interlocking-scale-imbrication.js';
import { twinSineInterferenceBands } from '../twin-sine-interference-bands.js';

// extend-2 (waves-scallops) — 2 new STATIC patterns for the Waves & Scallops family.
export const extendWavesScallops01: PatternGenerator[] = [
  interlockingScaleImbrication,
  twinSineInterferenceBands,
];
