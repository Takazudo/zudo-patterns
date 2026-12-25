import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'constellation-glint-arcs';

// scheme-mode: semantic - bg + arc-linked constellation glints from fg pool
export const constellationGlintArcs: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Constellation Glint Arcs',
    description: 'Sparkle nodes placed along faint curved constellation arcs, giving the field a composed celestial sweep.',
  }),
};
