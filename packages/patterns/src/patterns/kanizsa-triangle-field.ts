import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'kanizsa-triangle-field';

// scheme-mode: semantic - bg + inducer discs and negative illusory triangles from fg pool
export const kanizsaTriangleField: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Kanizsa Triangle Field',
    description:
      'Repeating Kanizsa illusion: three notched inducer discs imply bright triangular forms that are never explicitly outlined.',
  }),
};
