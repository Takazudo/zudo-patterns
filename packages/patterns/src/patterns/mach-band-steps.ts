import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'mach-band-steps';

// scheme-mode: semantic - bg + stepped luminance bands and edge halos from fg pool
export const machBandSteps: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Mach Band Steps',
    description:
      'Stepped tonal bands with narrow bright and dark edge halos, exaggerating contrast like a classic Mach band illusion.',
  }),
};
