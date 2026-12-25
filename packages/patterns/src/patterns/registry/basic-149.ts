import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ringRipplePulseGlow } from '../ring-ripple-pulse-glow.js';
import { circleScaleBreathe } from '../circle-scale-breathe.js';
import { ringRotateGlide } from '../ring-rotate-glide.js';
import { circleGleamShimmer } from '../circle-gleam-shimmer.js';
import { ringExpandMarch } from '../ring-expand-march.js';
import { circleSwapFlash } from '../circle-swap-flash.js';
import { ringSweepFade } from '../ring-sweep-fade.js';
import { circleColorSwap } from '../circle-color-swap.js';

/**
 * basic-149 — circles-rings +8 (animated). Eight CPU↔GPU twin animated circles &
 * rings patterns (pgen#2934): a rippling ring pulse glow, a breathing circle field, a
 * gliding ring rotation, a diagonal circle gleam shimmer, an outward-marching ring
 * expand, a flashing circle swap, a vertical ring sweep fade, and a color-swapping
 * concentric circle field.
 */
export const basic149: PatternGenerator[] = [
  ringRipplePulseGlow,
  circleScaleBreathe,
  ringRotateGlide,
  circleGleamShimmer,
  ringExpandMarch,
  circleSwapFlash,
  ringSweepFade,
  circleColorSwap,
];
