import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'travertine-pore-bands';

// scheme-mode: semantic - bg + sediment bands and pore voids from fg pool
export const travertinePoreBands: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Travertine Pore Bands',
    description:
      'Sedimentary travertine bands with wavy bedding lines and rounded pore voids scattered through the stone.',
  }),
};
