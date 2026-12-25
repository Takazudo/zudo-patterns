import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'haloed-sparkle-medley';

// scheme-mode: semantic - bg + haloed sparkle medley from fg pool
export const haloedSparkleMedley: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Haloed Sparkle Medley',
    description: 'A medley of four-point sparkles with soft halo blooms and small companion dots for a layered glitter feel.',
  }),
};
