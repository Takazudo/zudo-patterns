import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'fiber-optic-strand-bundle';

// scheme-mode: semantic - bg + bundled optical strands and glowing endpoints from fg pool
export const fiberOpticStrandBundle: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Fiber-Optic Strand Bundle',
    description:
      'Curving fiber-optic strands sweep from one side of the canvas to the other, ending in small luminous terminal dots.',
  }),
};
