import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'diagonal-sheen-sparkles';

// scheme-mode: semantic - bg + diagonal sheen bands and sparkles from fg pool
export const diagonalSheenSparkles: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Diagonal Sheen Sparkles',
    description: 'Broad translucent diagonal sheen bands crossed by small glints, like raking light over glossy material.',
  }),
};
