import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'bezold-effect-bars';

// scheme-mode: semantic - bg + identical test bars over alternating grounds from fg pool
export const bezoldEffectBars: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Bezold Effect Bars',
    description:
      'Identical test bars sit on alternating colored grounds, creating a Bezold-style context shift where the same color seems to change.',
  }),
};
