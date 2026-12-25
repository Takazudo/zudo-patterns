import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { starTwinklePulse } from '../star-twinkle-pulse.js';
import { crossScaleBreathe } from '../cross-scale-breathe.js';
import { starSpinGlide } from '../star-spin-glide.js';
import { crossGleamShimmer } from '../cross-gleam-shimmer.js';
import { starBurstMarch } from '../star-burst-march.js';
import { crossSwapFlash } from '../cross-swap-flash.js';
import { starSweepFade } from '../star-sweep-fade.js';
import { crossColorSwap } from '../cross-color-swap.js';

/**
 * basic-150 — crosses-stars-icons +8 (animated). Eight CPU↔GPU twin animated
 * crosses, stars & icons patterns (pgen#2934): a twinkling starburst pulse, a
 * breathing plus-cross grid, a gliding star spin, a diagonal cross gleam
 * shimmer, an outward-marching star burst, a flashing cross swap, a vertical
 * star sweep fade, and a color-swapping plus-cross grid.
 */
export const basic150: PatternGenerator[] = [
  starTwinklePulse,
  crossScaleBreathe,
  starSpinGlide,
  crossGleamShimmer,
  starBurstMarch,
  crossSwapFlash,
  starSweepFade,
  crossColorSwap,
];
