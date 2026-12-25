import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { plaidWarpShift } from '../plaid-warp-shift.js';
import { ginghamFadePulseCycle } from '../gingham-fade-pulse-cycle.js';
import { checkDiagonalSweepGlide } from '../check-diagonal-sweep-glide.js';
import { weaveThreadShimmerCross } from '../weave-thread-shimmer-cross.js';
import { checkColorCycleMarch } from '../check-color-cycle-march.js';
import { tartanBandSlideDrift } from '../tartan-band-slide-drift.js';
import { checkGridPulseBreathe } from '../check-grid-pulse-breathe.js';
import { warpWeaveBiasDrift } from '../warp-weave-bias-drift.js';

// Batch 265 — checks-plaids +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 221 (orig 134))
export const basic265: PatternGenerator[] = [
  plaidWarpShift,
  ginghamFadePulseCycle,
  checkDiagonalSweepGlide,
  weaveThreadShimmerCross,
  checkColorCycleMarch,
  tartanBandSlideDrift,
  checkGridPulseBreathe,
  warpWeaveBiasDrift,
];
