import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { flyFishingLoops } from '../fly-fishing-loops.js';
import { goatLedgeZigzags } from '../goat-ledge-zigzags.js';
import { lazyRiverFloaters } from '../lazy-river-floaters.js';
import { mountainRailwayTunnels } from '../mountain-railway-tunnels.js';
import { snowShovelMazes } from '../snow-shovel-mazes.js';

export const creative50r13B01: PatternGenerator[] = [
  lazyRiverFloaters,
  flyFishingLoops,
  snowShovelMazes,
  mountainRailwayTunnels,
  goatLedgeZigzags,
];
