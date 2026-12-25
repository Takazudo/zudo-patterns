import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'cyanotype-blueprint-wash';

// scheme-mode: semantic - bg + blueprint grid and construction arcs from fg pool
export const cyanotypeBlueprintWash: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Cyanotype Blueprint Wash',
    description:
      'Blueprint-style construction sheet with a fine drafting grid, dashed circles, crosshairs, and pale technical linework.',
  }),
};
