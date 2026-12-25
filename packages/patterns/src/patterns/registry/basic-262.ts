// Batch 262 — stripes-lines +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 218 (orig 131))
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { marchingStripeBand } from '../marching-stripe-band.js';
import { barberpoleHelixSpin } from '../barberpole-helix-spin.js';
import { pinstripeWidthBreathe } from '../pinstripe-width-breathe.js';
import { pinstripeSlideShift } from '../pinstripe-slide-shift.js';
import { gradientStripePan } from '../gradient-stripe-pan.js';
import { stripeTickScroll } from '../stripe-tick-scroll.js';
import { stripeWaveWarp } from '../stripe-wave-warp.js';
import { stripeHueCycle } from '../stripe-hue-cycle.js';

export const basic262: PatternGenerator[] = [
  marchingStripeBand,
  barberpoleHelixSpin,
  pinstripeWidthBreathe,
  pinstripeSlideShift,
  gradientStripePan,
  stripeTickScroll,
  stripeWaveWarp,
  stripeHueCycle,
];
