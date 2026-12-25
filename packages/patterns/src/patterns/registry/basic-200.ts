import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { halftoneDotThrob } from '../halftone-dot-throb.js';
import { cmykChannelDrift } from '../cmyk-channel-drift.js';
import { risographShimmer } from '../risograph-shimmer.js';
import { ditherFlow } from '../dither-flow.js';
import { screenAngleRotate } from '../screen-angle-rotate.js';
import { errorDiffusionCrawl } from '../error-diffusion-crawl.js';
import { duotoneSweep } from '../duotone-sweep.js';
import { newsprintFlicker } from '../newsprint-flicker.js';

// Batch 200 — print-halftone-dither +8 (animated) (epic pgen#2960)
export const basic200: PatternGenerator[] = [
  halftoneDotThrob,
  cmykChannelDrift,
  risographShimmer,
  ditherFlow,
  screenAngleRotate,
  errorDiffusionCrawl,
  duotoneSweep,
  newsprintFlicker,
];
