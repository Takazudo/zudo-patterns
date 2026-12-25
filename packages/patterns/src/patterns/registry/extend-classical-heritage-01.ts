import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { flutedPilasterFrieze } from '../fluted-pilaster-frieze.js';
import { pateraDiscFrieze } from '../patera-disc-frieze.js';

// extend-2 (classical-heritage) — +2 static classical ornament patterns
export const extendClassicalHeritage01: PatternGenerator[] = [
  flutedPilasterFrieze,
  pateraDiscFrieze,
];
