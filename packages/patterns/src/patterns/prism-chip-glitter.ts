import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'prism-chip-glitter';

// scheme-mode: semantic - bg + prism chip glitter from fg pool
export const prismChipGlitter: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Prism Chip Glitter',
    description: 'Irregular translucent prism chips with occasional flashes, like tiny reflective glitter flakes.',
  }),
};
