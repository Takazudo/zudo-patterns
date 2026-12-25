import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { breezeBlockShadowScreen } from '../breeze-block-shadow-screen.js';
import { splitFlapBoardMosaic } from '../split-flap-board-mosaic.js';
import { pentominoExactCover } from '../pentomino-exact-cover.js';

export const extendStatic20V2C2: PatternGenerator[] = [
  breezeBlockShadowScreen,
  splitFlapBoardMosaic,
  pentominoExactCover,
];
