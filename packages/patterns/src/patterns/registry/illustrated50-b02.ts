import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chalkboardDoodles } from '../chalkboard-doodles.js';
import { crayonScribbleBlocks } from '../crayon-scribble-blocks.js';
import { markerSwipeOverlaps } from '../marker-swipe-overlaps.js';
import { oneLineFaces } from '../one-line-faces.js';
import { pencilHatchPatches } from '../pencil-hatch-patches.js';

export const illustrated50B02: PatternGenerator[] = [
  crayonScribbleBlocks,
  chalkboardDoodles,
  oneLineFaces,
  pencilHatchPatches,
  markerSwipeOverlaps,
];
