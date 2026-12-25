import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'cracked-ice-floe';

// scheme-mode: semantic - bg + translucent floes and fracture lines from fg pool
export const crackedIceFloe: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Cracked Ice Floe',
    description:
      'Translucent ice floe plates packed across the field, with secondary hairline fractures cutting through the frozen surface.',
  }),
};
