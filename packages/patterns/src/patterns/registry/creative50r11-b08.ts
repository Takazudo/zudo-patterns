import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { geodeCreatureNursery } from '../geode-creature-nursery.js';
import { goldfishScoopPools } from '../goldfish-scoop-pools.js';
import { mouseWallPassages } from '../mouse-wall-passages.js';
import { robotGardenerRows } from '../robot-gardener-rows.js';
import { stiltWalkerParade } from '../stilt-walker-parade.js';

export const creative50r11B08: PatternGenerator[] = [
  mouseWallPassages,
  geodeCreatureNursery,
  robotGardenerRows,
  stiltWalkerParade,
  goldfishScoopPools,
];
