import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { baggageCarouselMixups } from '../baggage-carousel-mixups.js';
import { checkeredTaxiJam } from '../checkered-taxi-jam.js';
import { letterboxWallStories } from '../letterbox-wall-stories.js';
import { pianoHoistMovers } from '../piano-hoist-movers.js';
import { roofRidgeCats } from '../roof-ridge-cats.js';

export const creative50r14B05: PatternGenerator[] = [
  letterboxWallStories,
  roofRidgeCats,
  checkeredTaxiJam,
  pianoHoistMovers,
  baggageCarouselMixups,
];
