import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { capillarySoakFront } from '../capillary-soak-front.js';
import { contourBasinFillTide } from '../contour-basin-fill-tide.js';
import { interferometerFringeShear } from '../interferometer-fringe-shear.js';
import { marangoniCellMosaic } from '../marangoni-cell-mosaic.js';

/** Wet-media and terrain originals for Shader-Inspired Patterns 40, issue pgen#4980. */
export const shaderInspired40B05: PatternGenerator[] = [
  marangoniCellMosaic,
  interferometerFringeShear,
  capillarySoakFront,
  contourBasinFillTide,
];
