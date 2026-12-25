import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'micro-glitter-dust';

// scheme-mode: semantic - bg + fine glitter dust from fg pool
export const microGlitterDust: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Micro Glitter Dust',
    description: 'Fine glitter dust made from tiny dots and occasional pin-ray sparkles for low-weight shimmer texture.',
  }),
};
