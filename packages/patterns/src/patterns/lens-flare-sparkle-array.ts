import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'lens-flare-sparkle-array';

// scheme-mode: semantic - bg + lens-flare sparkle array from fg pool
export const lensFlareSparkleArray: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Lens-Flare Sparkle Array',
    description: 'A loose array of small lens-flare crosses and glow dots for a clean photographic sparkle overlay feel.',
  }),
};
