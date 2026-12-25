import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triangleFlipShimmer } from '../triangle-flip-shimmer.js';
import { harlequinShimmerDrift } from '../harlequin-shimmer-drift.js';
import { diamondPulseBloom } from '../diamond-pulse-bloom.js';
import { triangleWaveSweep } from '../triangle-wave-sweep.js';
import { rotatingTrianglePinwheel } from '../rotating-triangle-pinwheel.js';
import { diamondGridDrift } from '../diamond-grid-drift.js';
import { tessellationMorphFlow } from '../tessellation-morph-flow.js';
import { kiteShimmerFan } from '../kite-shimmer-fan.js';

// Batch 266 — triangles-diamonds +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 222 (orig 135))
export const basic266: PatternGenerator[] = [
  triangleFlipShimmer,
  harlequinShimmerDrift,
  diamondPulseBloom,
  triangleWaveSweep,
  rotatingTrianglePinwheel,
  diamondGridDrift,
  tessellationMorphFlow,
  kiteShimmerFan,
];
