import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { frondSwayBreeze } from '../frond-sway-breeze.js';
import { petalBloomUnfurl } from '../petal-bloom-unfurl.js';
import { vineTendrilCreep } from '../vine-tendril-creep.js';
import { coralPolypBreathe } from '../coral-polyp-breathe.js';
import { petalDriftCurrent } from '../petal-drift-current.js';
import { cellMembranePulse } from '../cell-membrane-pulse.js';
import { butterflyWingFlutter } from '../butterfly-wing-flutter.js';
import { leopardCoatShimmer } from '../leopard-coat-shimmer.js';

// Batch 170 — Nature, Botanical & Animal animated pack (basic-170): 8 CPU↔GPU
// animated twins — swaying fronds, blooming flower, creeping vine, breathing
// coral, drifting petals, pulsing cells, butterfly flutter, leopard shimmer.
export const basic170: PatternGenerator[] = [
  frondSwayBreeze,
  petalBloomUnfurl,
  vineTendrilCreep,
  coralPolypBreathe,
  petalDriftCurrent,
  cellMembranePulse,
  butterflyWingFlutter,
  leopardCoatShimmer,
];
