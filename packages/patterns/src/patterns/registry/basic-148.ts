import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { waveScrollDrift } from '../wave-scroll-drift.js';
import { scallopScaleBreathe } from '../scallop-scale-breathe.js';
import { waveRippleWarp } from '../wave-ripple-warp.js';
import { scallopGlideMarch } from '../scallop-glide-march.js';
import { waveGleamShimmer } from '../wave-gleam-shimmer.js';
import { scallopSwellPulse } from '../scallop-swell-pulse.js';
import { waveSweepFade } from '../wave-sweep-fade.js';
import { scallopColorSwap } from '../scallop-color-swap.js';

/**
 * basic-148 — waves-scallops +8 (animated). Eight CPU↔GPU twin animated waves &
 * scallops patterns (pgen#2934): a sideways-drifting wave scroll, a breathing
 * scallop field, a radially-warping wave ripple, a marching scallop glide, a
 * diagonal gleam shimmer over waves, a swelling scallop pulse, a vertical wave
 * sweep fade, and a color-swapping scallop field.
 */
export const basic148: PatternGenerator[] = [
  waveScrollDrift,
  scallopScaleBreathe,
  waveRippleWarp,
  scallopGlideMarch,
  waveGleamShimmer,
  scallopSwellPulse,
  waveSweepFade,
  scallopColorSwap,
];
