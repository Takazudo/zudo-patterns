import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { heighwayTwindragon } from '../heighway-twindragon.js';
import { sierpinskiArrowheadCurve } from '../sierpinski-arrowhead-curve.js';

// extend-2 (fractals-lsystems) — 2 new STATIC patterns for the Fractals & L-Systems family.
export const extendFractalsLsystems01: PatternGenerator[] = [
  heighwayTwindragon,
  sierpinskiArrowheadCurve,
];
