import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { bookwormTunnelMaze } from '../bookworm-tunnel-maze.js';
import { crabAndStarfishTiles } from '../crab-and-starfish-tiles.js';
import { pebblePathLayers } from '../pebble-path-layers.js';
import { postageStampShips } from '../postage-stamp-ships.js';
import { snailTrailPainters } from '../snail-trail-painters.js';

export const creative50r27B04: PatternGenerator[] = [
  pebblePathLayers,
  snailTrailPainters,
  postageStampShips,
  bookwormTunnelMaze,
  crabAndStarfishTiles,
];
