import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'thin-section-birefringence';

// scheme-mode: semantic - bg + mineral polygons and interference hatching from fg pool
export const thinSectionBirefringence: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Thin-Section Birefringence',
    description:
      'Polarized microscope thin section: polygonal mineral grains with mixed interference colors and fine extinction hatching.',
  }),
};
