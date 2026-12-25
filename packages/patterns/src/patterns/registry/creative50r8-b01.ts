import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { braidedRiverDelta } from '../braided-river-delta.js';
import { iceFishingAurora } from '../ice-fishing-aurora.js';
import { sandflatTideRipples } from '../sandflat-tide-ripples.js';
import { tornadoFarmSpirals } from '../tornado-farm-spirals.js';
import { tulipFieldWindmills } from '../tulip-field-windmills.js';

export const creative50r8B01: PatternGenerator[] = [
  tornadoFarmSpirals,
  iceFishingAurora,
  braidedRiverDelta,
  tulipFieldWindmills,
  sandflatTideRipples,
];
