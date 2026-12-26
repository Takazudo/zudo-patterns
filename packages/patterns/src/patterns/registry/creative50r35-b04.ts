import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { brickTrainBuilders } from '../brick-train-builders.js';
import { elephantTrunkWriting } from '../elephant-trunk-writing.js';
import { penguinAndFishTiles } from '../penguin-and-fish-tiles.js';
import { sealBallAcademy } from '../seal-ball-academy.js';
import { umbrellaTaxiRank } from '../umbrella-taxi-rank.js';

export const creative50r35B04: PatternGenerator[] = [
  brickTrainBuilders,
  elephantTrunkWriting,
  umbrellaTaxiRank,
  sealBallAcademy,
  penguinAndFishTiles,
];
