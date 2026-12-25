import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { trefoilKnotWeave } from '../trefoil-knot-weave.js';
import { talbotCurveLoops } from '../talbot-curve-loops.js';

// extend-2 (curves-spirographs) — 2 new STATIC patterns for the Curves & Spirographs family.
export const extendCurvesSpirographs01: PatternGenerator[] = [
  trefoilKnotWeave,
  talbotCurveLoops,
];
