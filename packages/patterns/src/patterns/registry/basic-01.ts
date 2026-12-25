import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { stripesHorizontal } from '../stripes-horizontal.js';
import { stripesVertical } from '../stripes-vertical.js';
import { stripesDiagonal } from '../stripes-diagonal.js';
import { pinstripe } from '../pinstripe.js';
import { stripesGrouped } from '../stripes-grouped.js';
import { stripesTapered } from '../stripes-tapered.js';
import { stripesCandy } from '../stripes-candy.js';
import { stripesDashed } from '../stripes-dashed.js';

export const basic01: PatternGenerator[] = [
  stripesHorizontal,
  stripesVertical,
  stripesDiagonal,
  pinstripe,
  stripesGrouped,
  stripesTapered,
  stripesCandy,
  stripesDashed,
];
