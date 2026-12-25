import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'breadboard-hole-matrix';

// scheme-mode: semantic - bg + breadboard holes, rails, and socket rings from fg pool
export const breadboardHoleMatrix: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Breadboard Hole Matrix',
    description:
      'Electronics breadboard grid with socket holes, faint rail lines, and alternating contact groups laid out like a prototyping board.',
  }),
};
