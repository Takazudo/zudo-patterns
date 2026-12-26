import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { birdMigrationRoutes } from '../bird-migration-routes.js';
import { outriggerSailRace } from '../outrigger-sail-race.js';
import { rapidsRaftZigzags } from '../rapids-raft-zigzags.js';
import { stiltHouseLagoon } from '../stilt-house-lagoon.js';
import { turtleAndRayTiles } from '../turtle-and-ray-tiles.js';

export const creative50r17B07: PatternGenerator[] = [
  stiltHouseLagoon,
  outriggerSailRace,
  rapidsRaftZigzags,
  turtleAndRayTiles,
  birdMigrationRoutes,
];
