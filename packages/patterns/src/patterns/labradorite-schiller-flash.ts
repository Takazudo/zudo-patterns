import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'labradorite-schiller-flash';

// scheme-mode: semantic - bg + oblique iridescent schiller flashes from fg pool
export const labradoriteSchillerFlash: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Labradorite Schiller Flash',
    description:
      'Dark feldspar strata crossed by broad oblique iridescent flashes, evoking labradorite schiller and shifting mineral lamellae.',
  }),
};
