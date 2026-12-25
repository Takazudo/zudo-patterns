import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { checkGlideShift } from '../check-glide-shift.js';
import { checkSwapFlash } from '../check-swap-flash.js';
import { checkRippleWarp } from '../check-ripple-warp.js';
import { checkDiagonalCrawl } from '../check-diagonal-crawl.js';
import { checkScaleBreathe } from '../check-scale-breathe.js';
import { checkGleamShimmer } from '../check-gleam-shimmer.js';
import { ginghamFadeWeave } from '../gingham-fade-weave.js';
import { tartanGlideShift } from '../tartan-glide-shift.js';

/**
 * basic-145 — checks-plaids +8 (animated). Eight CPU↔GPU twin animated
 * Checks & Plaids patterns (pgen#2944): a gliding checkerboard, a color-swap flash,
 * a ripple warp, a crawling diagonal band, a breathing scale, a diagonal gleam
 * shimmer, a fading gingham weave and a sliding tartan sett.
 */
export const basic145: PatternGenerator[] = [
  checkGlideShift,
  checkSwapFlash,
  checkRippleWarp,
  checkDiagonalCrawl,
  checkScaleBreathe,
  checkGleamShimmer,
  ginghamFadeWeave,
  tartanGlideShift,
];
