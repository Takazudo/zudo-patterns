import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { domainWarpFlow } from '../domain-warp-flow.js';
import { fbmFieldDrift } from '../fbm-field-drift.js';
import { flowFieldStreamlineMarch } from '../flow-field-streamline-march.js';
import { marbleVeinUndulate } from '../marble-vein-undulate.js';
import { curlNoiseEddy } from '../curl-noise-eddy.js';
import { ridgedMultifractalPulse } from '../ridged-multifractal-pulse.js';
import { contourBandScroll } from '../contour-band-scroll.js';
import { smokeWispBillow } from '../smoke-wisp-billow.js';

// Batch 168 — Generative +20 (epic pgen#2957): Noise, Flow & Marble +8 (animated).
export const basic168: PatternGenerator[] = [
  domainWarpFlow,
  fbmFieldDrift,
  flowFieldStreamlineMarch,
  marbleVeinUndulate,
  curlNoiseEddy,
  ridgedMultifractalPulse,
  contourBandScroll,
  smokeWispBillow,
];
