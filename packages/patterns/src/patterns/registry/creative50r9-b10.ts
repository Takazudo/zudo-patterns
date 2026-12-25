import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cardHouseBuilders } from '../card-house-builders.js';
import { circleBecomesEverything } from '../circle-becomes-everything.js';
import { dotToDotAdventures } from '../dot-to-dot-adventures.js';
import { mirrorMazeVisitors } from '../mirror-maze-visitors.js';
import { unravellingTapestryMice } from '../unravelling-tapestry-mice.js';

export const creative50r9B10: PatternGenerator[] = [
  mirrorMazeVisitors,
  cardHouseBuilders,
  circleBecomesEverything,
  dotToDotAdventures,
  unravellingTapestryMice,
];
