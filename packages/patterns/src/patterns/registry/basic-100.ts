import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { checkRowMarch } from '../check-row-march.js';
import { plaidThreadCycle } from '../plaid-thread-cycle.js';
import { checkWaveRipple } from '../check-wave-ripple.js';
import { checkPulseBreathe } from '../check-pulse-breathe.js';
import { diagonalCheckCrawl } from '../diagonal-check-crawl.js';
import { ginghamGlowPulse } from '../gingham-glow-pulse.js';
import { checkSquareTwinkle } from '../check-square-twinkle.js';
import { harlequinDiamondShimmer } from '../harlequin-diamond-shimmer.js';
import { tartanWeaveGlow } from '../tartan-weave-glow.js';

// Batch 100 — Checks & Plaids family ANIMATED parity-to-30 gap-fill.
export const basic100: PatternGenerator[] = [
  checkRowMarch,
  plaidThreadCycle,
  checkWaveRipple,
  checkPulseBreathe,
  diagonalCheckCrawl,
  ginghamGlowPulse,
  checkSquareTwinkle,
  harlequinDiamondShimmer,
  tartanWeaveGlow,
];
