import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cityLightsAerial } from '../city-lights-aerial.js';
import { coralAtollIslands } from '../coral-atoll-islands.js';
import { pivotIrrigationFields } from '../pivot-irrigation-fields.js';
import { saltEvaporationPonds } from '../salt-evaporation-ponds.js';
import { treasureMapIsles } from '../treasure-map-isles.js';

export const creative50B05: PatternGenerator[] = [
  pivotIrrigationFields,
  saltEvaporationPonds,
  coralAtollIslands,
  cityLightsAerial,
  treasureMapIsles,
];
