import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rippleRingPulseRelay } from '../ripple-ring-pulse-relay.js';
import { bullseyeThrobPulse } from '../bullseye-throb-pulse.js';
import { expandingRingEmit } from '../expanding-ring-emit.js';
import { ringRotationSpokes } from '../ring-rotation-spokes.js';
import { haloThrobGlow } from '../halo-throb-glow.js';
import { concentricSweepArc } from '../concentric-sweep-arc.js';
import { orbitDriftSatellites } from '../orbit-drift-satellites.js';
import { ringShimmerTwinkle } from '../ring-shimmer-twinkle.js';

// Batch 269 — circles-rings +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 225 (orig 138))
export const basic269: PatternGenerator[] = [
  rippleRingPulseRelay,
  bullseyeThrobPulse,
  expandingRingEmit,
  ringRotationSpokes,
  haloThrobGlow,
  concentricSweepArc,
  orbitDriftSatellites,
  ringShimmerTwinkle,
];
