import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { fbmTurbulenceField } from '../fbm-turbulence-field.js';
import { domainWarpField } from '../domain-warp-field.js';
import { marbleVeinTurbulence } from '../marble-vein-turbulence.js';
import { woodGrainRings } from '../wood-grain-rings.js';
import { flowStreamlineField } from '../flow-streamline-field.js';
import { curlNoiseFlow } from '../curl-noise-flow.js';
import { ridgedMultifractal } from '../ridged-multifractal.js';
import { valueNoiseContours } from '../value-noise-contours.js';
import { topographicContourBands } from '../topographic-contour-bands.js';
import { smokeCloudWisps } from '../smoke-cloud-wisps.js';
import { watercolorBleedNoise } from '../watercolor-bleed-noise.js';
import { reactionDiffusionBlobs } from '../reaction-diffusion-blobs.js';

// Batch 167 — Generative +20 (epic pgen#2957): Noise, Flow & Marble +12 (static).
export const basic167: PatternGenerator[] = [
  fbmTurbulenceField,
  domainWarpField,
  marbleVeinTurbulence,
  woodGrainRings,
  flowStreamlineField,
  curlNoiseFlow,
  ridgedMultifractal,
  valueNoiseContours,
  topographicContourBands,
  smokeCloudWisps,
  watercolorBleedNoise,
  reactionDiffusionBlobs,
];
