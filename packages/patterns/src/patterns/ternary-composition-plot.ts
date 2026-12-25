import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'ternary-composition-plot';

// scheme-mode: semantic - bg + plotted composition points and triangular chart grid from fg pool
export const ternaryCompositionPlot: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Ternary Composition Plot',
    description:
      'Triangular ternary-composition charts tiled across the field, with barycentric gridlines and clustered sample points like alloy or mineral phase data.',
  }),
};
