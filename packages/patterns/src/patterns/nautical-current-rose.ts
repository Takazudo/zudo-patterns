import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'nautical-current-rose';

// scheme-mode: semantic - bg + current roses, compass ticks, and wave traces from fg pool
export const nauticalCurrentRose: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Nautical Current Rose',
    description:
      'Small nautical current roses tile the canvas, each combining compass tick marks, a flow arrow, and subtle wave traces.',
  }),
};
