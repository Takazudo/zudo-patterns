import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'schroeder-staircase-grid';

// scheme-mode: semantic - bg + reversible staircase parallelograms from fg pool
export const schroederStaircaseGrid: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Schroeder Staircase Grid',
    description:
      'Reversible Schroeder-staircase tiles made from slanted step facets that can read as ascending or descending rows.',
  }),
};
