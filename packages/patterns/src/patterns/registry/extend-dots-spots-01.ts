import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { voronoiSpotMosaic } from '../voronoi-spot-mosaic.js';
import { moireDotInterference } from '../moire-dot-interference.js';

export const extendDotsSpots01: PatternGenerator[] = [
  voronoiSpotMosaic,
  moireDotInterference,
];
