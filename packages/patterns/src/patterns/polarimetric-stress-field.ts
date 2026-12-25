import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'polarimetric-stress-field';

// scheme-mode: semantic - bg + photoelastic stress fringes from fg pool
export const polarimetricStressField: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Polarimetric Stress Field',
    description:
      'Overlapping photoelastic stress ellipses and faint fringe bands, like transparent material viewed through crossed polarizers.',
  }),
};
