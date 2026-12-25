import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { plusGrid } from '../plus-grid.js';
import { crossStitch } from '../cross-stitch.js';
import { swissCross } from '../swiss-cross.js';
import { plusDot } from '../plus-dot.js';
import { hashtagGrid } from '../hashtag-grid.js';
import { ticks } from '../ticks.js';
import { plusScattered } from '../plus-scattered.js';
import { xGrid } from '../x-grid.js';

export const basic09: PatternGenerator[] = [
  plusGrid,
  crossStitch,
  swissCross,
  plusDot,
  hashtagGrid,
  ticks,
  plusScattered,
  xGrid,
];
