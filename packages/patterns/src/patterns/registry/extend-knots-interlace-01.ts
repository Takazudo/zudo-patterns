// extend-2 — knots-interlace +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { solomonsKnotGrid } from '../solomons-knot-grid.js';
import { figureEightKnotChain } from '../figure-eight-knot-chain.js';

export const extendKnotsInterlace01: PatternGenerator[] = [
  solomonsKnotGrid,
  figureEightKnotChain,
];
