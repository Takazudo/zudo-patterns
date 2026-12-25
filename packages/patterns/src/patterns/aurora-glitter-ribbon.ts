import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'aurora-glitter-ribbon';

// scheme-mode: semantic - bg + aurora ribbons and glitter from fg pool
export const auroraGlitterRibbon: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Aurora Glitter Ribbon',
    description: 'Soft aurora-like ribbons sprinkled with glints, combining atmospheric glow with fine glitter texture.',
  }),
};
