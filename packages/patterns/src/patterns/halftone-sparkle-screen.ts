import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'halftone-sparkle-screen';

// scheme-mode: semantic - bg + halftone sparkle screen from fg pool
export const halftoneSparkleScreen: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Halftone Sparkle Screen',
    description: 'A dot-screen print texture interrupted by periodic star glints, like a manga sparkle tone plate.',
  }),
};
