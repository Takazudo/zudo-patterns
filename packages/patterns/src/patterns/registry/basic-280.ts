// Batch 280 — waves-scallops +5 (animated)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rollingScallopTide } from '../rolling-scallop-tide.js';
import { seigaihaDriftBands } from '../seigaiha-drift-bands.js';
import { undulatingSineCurtain } from '../undulating-sine-curtain.js';
import { pulsingRippleBloom } from '../pulsing-ripple-bloom.js';
import { swellingWaveRows } from '../swelling-wave-rows.js';

export const basic280: PatternGenerator[] = [
  rollingScallopTide,
  seigaihaDriftBands,
  undulatingSineCurtain,
  pulsingRippleBloom,
  swellingWaveRows,
];
