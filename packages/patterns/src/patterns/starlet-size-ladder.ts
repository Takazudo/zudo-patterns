import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'starlet-size-ladder';

// scheme-mode: semantic - bg + stepped starlet sizes from fg pool
export const starletSizeLadder: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Starlet Size Ladder',
    description: 'A repeating ladder of large, middle, and tiny four-point starlets arranged in a gentle diagonal rhythm.',
  }),
};
