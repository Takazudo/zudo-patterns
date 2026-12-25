import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'letterpress-debossed-type';

// scheme-mode: semantic - bg + debossed type shadows and ink fills from fg pool
export const letterpressDebossedType: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Letterpress Debossed Type',
    description:
      'Repeating serif glyphs rendered as letterpress impressions, with offset shadow and highlight passes that suggest pressed paper.',
  }),
};
