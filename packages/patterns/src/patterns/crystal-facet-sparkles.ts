import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'crystal-facet-sparkles';

// scheme-mode: semantic - bg + crystal facets and sparkles from fg pool
export const crystalFacetSparkles: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Crystal Facet Sparkles',
    description: 'Angular translucent crystal facets with small star glints placed at selected vertices and seams.',
  }),
};
