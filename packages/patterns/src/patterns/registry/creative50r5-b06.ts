import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { beehiveToMeadowMap } from '../beehive-to-meadow-map.js';
import { crystalCaveExplorers } from '../crystal-cave-explorers.js';
import { ironFilingFields } from '../iron-filing-fields.js';
import { mountainTrailMap } from '../mountain-trail-map.js';
import { snailGardenSpirals } from '../snail-garden-spirals.js';

export const creative50r5B06: PatternGenerator[] = [
  crystalCaveExplorers,
  mountainTrailMap,
  ironFilingFields,
  snailGardenSpirals,
  beehiveToMeadowMap,
];
