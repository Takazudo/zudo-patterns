import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { barberPoleHelixScroll } from '../barber-pole-helix-scroll.js';
import { marchingAntPerimeter } from '../marching-ant-perimeter.js';
import { waveWarpRippleLines } from '../wave-warp-ripple-lines.js';
import { breathingPinstripePulse } from '../breathing-pinstripe-pulse.js';
import { gradientBandGlide } from '../gradient-band-glide.js';
import { pinstripeShimmerGlint } from '../pinstripe-shimmer-glint.js';
import { accordionPleatBreathe } from '../accordion-pleat-breathe.js';
import { dashRelayMarquee } from '../dash-relay-marquee.js';

/**
 * basic-142 — stripes-lines +8 (animated). Eight CPU↔GPU twin animated
 * Stripes & Lines patterns (pgen#2938): a climbing barber-pole helix, crawling
 * marching ants, wave-displaced ripple lines, breathing pinstripes, gliding
 * gradient bands, a pinstripe shimmer glint, breathing accordion pleats, and a
 * travelling dash relay marquee.
 */
export const basic142: PatternGenerator[] = [
  barberPoleHelixScroll,
  marchingAntPerimeter,
  waveWarpRippleLines,
  breathingPinstripePulse,
  gradientBandGlide,
  pinstripeShimmerGlint,
  accordionPleatBreathe,
  dashRelayMarquee,
];
