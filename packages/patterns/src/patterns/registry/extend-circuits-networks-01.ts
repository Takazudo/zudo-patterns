import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { manhattanRoutingGrid } from '../manhattan-routing-grid.js';
import { subwayTransitLines } from '../subway-transit-lines.js';

// extend-2 (circuits-networks) — +2 static circuit/network patterns
export const extendCircuitsNetworks01: PatternGenerator[] = [
  manhattanRoutingGrid,
  subwayTransitLines,
];
