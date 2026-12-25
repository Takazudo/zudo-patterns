import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'spectrogram-waterfall-ridges';

// scheme-mode: semantic - bg + waterfall ridge traces from fg pool
export const spectrogramWaterfallRidges: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Spectrogram Waterfall Ridges',
    description:
      'Stacked frequency ridgelines that read like a signal spectrogram waterfall, with drifting peaks and translucent energy bands.',
  }),
};
