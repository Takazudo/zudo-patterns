import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'sparkle-border-corners';

// scheme-mode: semantic - bg + corner sparkle clusters from fg pool
export const sparkleBorderCorners: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Sparkle Border Corners',
    description: 'Four corner clusters of kirakira stars that frame the canvas while leaving the center quiet for content.',
  }),
};
