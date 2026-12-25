import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { astrolabeRetePlate } from '../astrolabe-rete-plate.js';
import { nomogramCalibratedScales } from '../nomogram-calibrated-scales.js';
import { fourBarCouplerAtlas } from '../four-bar-coupler-atlas.js';

export const extendStatic20V2A1: PatternGenerator[] = [
  astrolabeRetePlate,
  nomogramCalibratedScales,
  fourBarCouplerAtlas,
];
