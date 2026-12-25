import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'isogonic-declination-lines';

// scheme-mode: semantic - bg + magnetic declination contours and arrows from fg pool
export const isogonicDeclinationLines: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Isogonic Declination Lines',
    description:
      'Magnetic-declination map made from wavy isogonic contour lanes with compass arrows following the local northward drift.',
  }),
};
