import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triangleGlideShift } from '../triangle-glide-shift.js';
import { diamondScaleBreathe } from '../diamond-scale-breathe.js';
import { triangleFlipFlash } from '../triangle-flip-flash.js';
import { diamondRippleWarp } from '../diamond-ripple-warp.js';
import { triangleMarchCrawl } from '../triangle-march-crawl.js';
import { diamondGleamShimmer } from '../diamond-gleam-shimmer.js';
import { rhombusSweepFade } from '../rhombus-sweep-fade.js';
import { triangleColorSwap } from '../triangle-color-swap.js';

/**
 * basic-146 — triangles-diamonds +8 (animated). Eight CPU↔GPU twin animated
 * triangles & diamonds patterns (pgen#2934): a gliding triangle grid shift, a
 * breathing diamond scale, a flashing triangle flip, a ripple-warped diamond
 * grid, a diagonal-crawling triangle march, a diagonal gleam shimmer over
 * diamonds, a sweeping rhombus tessellation, and a color-swapping triangle grid.
 */
export const basic146: PatternGenerator[] = [
  triangleGlideShift,
  diamondScaleBreathe,
  triangleFlipFlash,
  diamondRippleWarp,
  triangleMarchCrawl,
  diamondGleamShimmer,
  rhombusSweepFade,
  triangleColorSwap,
];
