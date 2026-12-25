import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { aqueductArchTraffic } from '../aqueduct-arch-traffic.js';
import { baobabTreeMarkets } from '../baobab-tree-markets.js';
import { bricklayerBondWalls } from '../bricklayer-bond-walls.js';
import { canalLockStaircase } from '../canal-lock-staircase.js';
import { trollBridgeTolls } from '../troll-bridge-tolls.js';

export const creative50r10B02: PatternGenerator[] = [
  canalLockStaircase,
  trollBridgeTolls,
  aqueductArchTraffic,
  bricklayerBondWalls,
  baobabTreeMarkets,
];
