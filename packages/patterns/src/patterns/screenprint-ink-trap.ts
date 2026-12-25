import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'screenprint-ink-trap';

// scheme-mode: semantic - bg + overlapping screenprint blocks and trap gaps from fg pool
export const screenprintInkTrap: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Screenprint Ink Trap',
    description:
      'Overlapping block-color screenprint cells with small knocked-out ink-trap gaps where layers meet and misregister.',
  }),
};
