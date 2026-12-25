// extend-2 — print-halftone-dither +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { clusteredDotDither } from '../clustered-dot-dither.js';
import { mezzotintGrain } from '../mezzotint-grain.js';

export const extendPrintHalftoneDither01: PatternGenerator[] = [
  clusteredDotDither,
  mezzotintGrain,
];
