import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chevronGlideMarch } from '../chevron-glide-march.js';
import { zigzagWaveWarp } from '../zigzag-wave-warp.js';
import { chevronFlipFlash } from '../chevron-flip-flash.js';
import { zigzagScrollCrawl } from '../zigzag-scroll-crawl.js';
import { chevronScaleBreathe } from '../chevron-scale-breathe.js';
import { zigzagGleamShimmer } from '../zigzag-gleam-shimmer.js';
import { chevronSweepFade } from '../chevron-sweep-fade.js';
import { zigzagColorSwap } from '../zigzag-color-swap.js';

/**
 * basic-147 — zigzag-chevron +8 (animated). Eight CPU↔GPU twin animated zigzag
 * & chevron patterns (pgen#2934): a marching chevron glide, a warping zigzag wave, a
 * flashing chevron flip, a vertically-crawling zigzag scroll, a breathing
 * chevron scale, a diagonal gleam shimmer over zigzags, a sweeping chevron fade,
 * and a color-swapping zigzag.
 */
export const basic147: PatternGenerator[] = [
  chevronGlideMarch,
  zigzagWaveWarp,
  chevronFlipFlash,
  zigzagScrollCrawl,
  chevronScaleBreathe,
  zigzagGleamShimmer,
  chevronSweepFade,
  zigzagColorSwap,
];
