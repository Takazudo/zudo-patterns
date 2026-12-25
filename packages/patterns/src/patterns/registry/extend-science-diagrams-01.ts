import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chromatographyBands } from '../chromatography-bands.js';
import { titrationCurveGrid } from '../titration-curve-grid.js';

export const extendScienceDiagrams01: PatternGenerator[] = [
  chromatographyBands,
  titrationCurveGrid,
];
