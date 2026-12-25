import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { isohyetPrecipMap } from '../isohyet-precip-map.js';
import { faultBlockMosaic } from '../fault-block-mosaic.js';

export const extendMapsTerrain01: PatternGenerator[] = [
  isohyetPrecipMap,
  faultBlockMosaic,
];
