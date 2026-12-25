import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'ribbon-trail-sparkles';

// scheme-mode: semantic - bg + flowing ribbon sparkle trails from fg pool
export const ribbonTrailSparkles: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Ribbon Trail Sparkles',
    description: 'Separated glints flowing along diagonal ribbon paths, like a static trail of glittering motion.',
  }),
};
