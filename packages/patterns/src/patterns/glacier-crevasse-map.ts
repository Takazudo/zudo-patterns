import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'glacier-crevasse-map';

// scheme-mode: semantic - bg + glacier flowlines and crevasse cracks from fg pool
export const glacierCrevasseMap: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Glacier Crevasse Map',
    description:
      'Glacier surface map with quiet flowlines and jagged crevasse marks crossing the ice field at varied angles and depths.',
  }),
};
