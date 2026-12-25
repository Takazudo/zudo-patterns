import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { saffmanTaylorFingering } from '../saffman-taylor-fingering.js';
import { schlierenShockCells } from '../schlieren-shock-cells.js';

export const extendStatic20V2C1: PatternGenerator[] = [
  saffmanTaylorFingering,
  schlierenShockCells,
];
