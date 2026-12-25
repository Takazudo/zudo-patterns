import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'impossible-fork-tiles';

// scheme-mode: semantic - bg + repeated impossible fork linework from fg pool
export const impossibleForkTiles: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Impossible Fork Tiles',
    description:
      'Tiled impossible forks, each resolving three parallel prongs into a two-prong join for a compact blivet-style optical contradiction.',
  }),
};
