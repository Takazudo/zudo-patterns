import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'dreamy-shojo-star-curtain';

// scheme-mode: semantic - bg + vertical shojo star curtain from fg pool
export const dreamyShojoStarCurtain: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Dreamy Shojo Star Curtain',
    description: 'Vertical curtains of soft star glints with quieter center weighting for characters or foreground illustration.',
  }),
};
