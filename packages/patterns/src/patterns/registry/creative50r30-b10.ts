import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { accordionBusRiders } from '../accordion-bus-riders.js';
import { glassSlipperFitting } from '../glass-slipper-fitting.js';
import { parcelStringPuzzle } from '../parcel-string-puzzle.js';
import { potionShopSpills } from '../potion-shop-spills.js';
import { robotVacuumRally } from '../robot-vacuum-rally.js';

export const creative50r30B10: PatternGenerator[] = [
  robotVacuumRally,
  potionShopSpills,
  parcelStringPuzzle,
  glassSlipperFitting,
  accordionBusRiders,
];
