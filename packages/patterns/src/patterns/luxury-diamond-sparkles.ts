import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'luxury-diamond-sparkles';

// scheme-mode: semantic - bg + diamond-core sparkles from fg pool
export const luxuryDiamondSparkles: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Luxury Diamond Sparkles',
    description: 'Diamond-core twinkles in a premium grid-scatter hybrid, suited to jewelry, beauty, and luxury backgrounds.',
  }),
};
