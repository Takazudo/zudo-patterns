import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rollingSwellDrift } from '../rolling-swell-drift.js';
import { scallopMarch } from '../scallop-march.js';
import { breathingArches } from '../breathing-arches.js';
import { tideRiseFall } from '../tide-rise-fall.js';
import { rippleRingsPulse } from '../ripple-rings-pulse.js';
import { ogeeShimmer } from '../ogee-shimmer.js';
import { rollingHillsParallax } from '../rolling-hills-parallax.js';
import { undulatingRibbonWave } from '../undulating-ribbon-wave.js';
import { crossSwellInterference } from '../cross-swell-interference.js';
import { scallopEdgeShimmer } from '../scallop-edge-shimmer.js';

// Batch 71 — Waves & Scallops family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic71: PatternGenerator[] = [
  rollingSwellDrift,
  scallopMarch,
  breathingArches,
  tideRiseFall,
  rippleRingsPulse,
  ogeeShimmer,
  rollingHillsParallax,
  undulatingRibbonWave,
  crossSwellInterference,
  scallopEdgeShimmer,
];
