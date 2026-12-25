import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'risograph-glitter-speckle';

// scheme-mode: semantic - bg + risograph glitter speckles from fg pool
export const risographGlitterSpeckle: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Risograph Glitter Speckle',
    description: 'Print-grain speckles with sparse tiny star flecks, giving kirakira texture a softer risograph edge.',
  }),
};
