import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'woodcut-gouge-field';

// scheme-mode: semantic - bg + carved gouge strokes from fg pool
export const woodcutGougeField: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Woodcut Gouge Field',
    description:
      'Dense curved gouge marks sweep across the field like hand-carved woodblock cuts and uneven relief-print strokes.',
  }),
};
