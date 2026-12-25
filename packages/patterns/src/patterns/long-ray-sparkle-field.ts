import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'long-ray-sparkle-field';

// scheme-mode: semantic - bg + long lens-like ray sparkles from fg pool
export const longRaySparkleField: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Long-Ray Sparkle Field',
    description: 'Sparse elongated sparkle rays with thin vertical and horizontal flares, like clean star glints on a polished surface.',
  }),
};
