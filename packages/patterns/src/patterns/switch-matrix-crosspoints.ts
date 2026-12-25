import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'switch-matrix-crosspoints';

// scheme-mode: semantic - bg + relay grid lines and crosspoint contacts from fg pool
export const switchMatrixCrosspoints: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Switch Matrix Crosspoints',
    description:
      'Relay-switch matrix made from orthogonal bus lines, circular contact nodes, and highlighted crosspoints at selected intersections.',
  }),
};
