import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'bga-solder-ball-array';

// scheme-mode: semantic - bg + solder ball grid and occasional fanout traces from fg pool
export const bgaSolderBallArray: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'BGA Solder Ball Array',
    description:
      'Ball-grid-array package field: shaded solder spheres in a regular matrix with occasional diagonal fanout trace hints.',
  }),
};
