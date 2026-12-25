import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'phase-space-poincare-map';

// scheme-mode: semantic - bg + phase trajectories, arrows, and section dots from fg pool
export const phaseSpacePoincareMap: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Phase-Space Poincare Map',
    description:
      'Dynamical-systems phase-space sheet with vector-field arrows, looping trajectories, and discrete Poincare section sample dots.',
  }),
};
