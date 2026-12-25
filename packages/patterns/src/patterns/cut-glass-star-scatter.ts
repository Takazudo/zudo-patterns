import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'cut-glass-star-scatter';

// scheme-mode: semantic - bg + cut-glass stars from fg pool
export const cutGlassStarScatter: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Cut-Glass Star Scatter',
    description: 'Gem-like diamond cuts crossed by star flashes, creating a crisp cut-glass sparkle scatter.',
  }),
};
