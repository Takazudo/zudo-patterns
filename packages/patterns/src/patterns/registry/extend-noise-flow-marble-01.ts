import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { marbleFractureVein } from '../marble-fracture-vein.js';
import { noiseStratifiedTerraces } from '../noise-stratified-terraces.js';

export const extendNoiseFlowMarble01: PatternGenerator[] = [
  marbleFractureVein,
  noiseStratifiedTerraces,
];
