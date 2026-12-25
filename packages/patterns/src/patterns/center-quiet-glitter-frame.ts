import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'center-quiet-glitter-frame';

// scheme-mode: semantic - bg + glitter frame from fg pool
export const centerQuietGlitterFrame: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Center-Quiet Glitter Frame',
    description: 'A glitter frame concentrated near the canvas margins, intentionally preserving quiet space in the center.',
  }),
};
