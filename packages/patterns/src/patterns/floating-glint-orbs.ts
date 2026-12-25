import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'floating-glint-orbs';

// scheme-mode: semantic - bg + floating glint orbs from fg pool
export const floatingGlintOrbs: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Floating Glint Orbs',
    description: 'Floating bokeh-like orbs with tiny star glints embedded in their glow, balancing depth and sparkle.',
  }),
};
