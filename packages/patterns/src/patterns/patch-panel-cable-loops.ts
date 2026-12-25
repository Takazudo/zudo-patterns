import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'patch-panel-cable-loops';

// scheme-mode: semantic - bg + patch ports and looping cable paths from fg pool
export const patchPanelCableLoops: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Patch Panel Cable Loops',
    description:
      'Network patch panel rows with small ports connected by sagging cable loops that arc between rack positions.',
  }),
};
