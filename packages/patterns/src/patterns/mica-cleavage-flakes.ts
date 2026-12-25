import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'mica-cleavage-flakes';

// scheme-mode: semantic - bg + overlapping laminar mica flakes from fg pool
export const micaCleavageFlakes: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Mica Cleavage Flakes',
    description:
      'Layered mica-like cleavage flakes: thin tilted parallelograms overlap with small edge highlights and laminar split lines.',
  }),
};
