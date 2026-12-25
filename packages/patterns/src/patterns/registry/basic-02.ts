import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { polkaDots } from '../polka-dots.js';
import { polkaDotsOffset } from '../polka-dots-offset.js';
import { pinDots } from '../pin-dots.js';
import { dotsLarge } from '../dots-large.js';
import { dotsRing } from '../dots-ring.js';
import { dotsTwoSize } from '../dots-two-size.js';
import { dotsGridCross } from '../dots-grid-cross.js';
import { dotsDiagonal } from '../dots-diagonal.js';

export const basic02: PatternGenerator[] = [
  polkaDots,
  polkaDotsOffset,
  pinDots,
  dotsLarge,
  dotsRing,
  dotsTwoSize,
  dotsGridCross,
  dotsDiagonal,
];
