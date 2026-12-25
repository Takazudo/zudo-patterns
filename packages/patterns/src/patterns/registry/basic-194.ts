import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contourMorphDrift } from '../contour-morph-drift.js';
import { tideBathymetryPulse } from '../tide-bathymetry-pulse.js';
import { riverFlowChannels } from '../river-flow-channels.js';
import { terrainElevationBreathe } from '../terrain-elevation-breathe.js';
import { hillshadeLightSweep } from '../hillshade-light-sweep.js';
import { isolineRipple } from '../isoline-ripple.js';
import { glacierCreepFlow } from '../glacier-creep-flow.js';
import { sedimentBandScroll } from '../sediment-band-scroll.js';

// Batch 194 — maps-terrain +8 (animated) (epic pgen#2960)
export const basic194: PatternGenerator[] = [
  contourMorphDrift,
  tideBathymetryPulse,
  riverFlowChannels,
  terrainElevationBreathe,
  hillshadeLightSweep,
  isolineRipple,
  glacierCreepFlow,
  sedimentBandScroll,
];
