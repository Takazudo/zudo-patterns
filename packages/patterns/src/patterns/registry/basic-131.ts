import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { mistyDepthWash } from '../misty-depth-wash.js';
import { twilightGradientBand } from '../twilight-gradient-band.js';
import { radialColorBurst } from '../radial-color-burst.js';
import { softGrainVeil } from '../soft-grain-veil.js';
import { dualToneHorizon } from '../dual-tone-horizon.js';
import { prismaticEdgeGlow } from '../prismatic-edge-glow.js';
import { velvetCornerShade } from '../velvet-corner-shade.js';
import { emberLightPool } from '../ember-light-pool.js';
import { frostedDiagonalSheen } from '../frosted-diagonal-sheen.js';
import { haloRingWash } from '../halo-ring-wash.js';
import { sunsetTemperatureRamp } from '../sunset-temperature-ramp.js';
import { speckledNoiseField } from '../speckled-noise-field.js';

// Batch 131 — Foundations +12 (static), epic pgen#2935: clean backgrounds —
// washes, gradients, vignettes, duotone fields, grain/bokeh light pools.
export const basic131: PatternGenerator[] = [
  mistyDepthWash,
  twilightGradientBand,
  radialColorBurst,
  softGrainVeil,
  dualToneHorizon,
  prismaticEdgeGlow,
  velvetCornerShade,
  emberLightPool,
  frostedDiagonalSheen,
  haloRingWash,
  sunsetTemperatureRamp,
  speckledNoiseField,
];
