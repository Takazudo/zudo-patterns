import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { radialVoronoiFracture } from '../radial-voronoi-fracture.js';
import { weightedDiscMosaic } from '../weighted-disc-mosaic.js';

export const extendCellsVoronoiPacking01: PatternGenerator[] = [
  radialVoronoiFracture,
  weightedDiscMosaic,
];
