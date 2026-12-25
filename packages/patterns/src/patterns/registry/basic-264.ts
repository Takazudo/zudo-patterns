// Batch 264 — grids-lattices +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 220 (orig 133))
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { gridPulseBloom } from '../grid-pulse-bloom.js';
import { latticeShimmerDrift } from '../lattice-shimmer-drift.js';
import { meshWaveRipple } from '../mesh-wave-ripple.js';
import { scrollingGridMarch } from '../scrolling-grid-march.js';
import { windowpaneBreathe } from '../windowpane-breathe.js';
import { nodeBlinkGrid } from '../node-blink-grid.js';
import { warpingLatticeFlow } from '../warping-lattice-flow.js';
import { gridSweepBand } from '../grid-sweep-band.js';

export const basic264: PatternGenerator[] = [
  gridPulseBloom,
  latticeShimmerDrift,
  meshWaveRipple,
  scrollingGridMarch,
  windowpaneBreathe,
  nodeBlinkGrid,
  warpingLatticeFlow,
  gridSweepBand,
];
