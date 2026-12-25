import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rippleWaveDots } from '../ripple-wave-dots.js';
import { dotTwinkle } from '../dot-twinkle.js';
import { confettiDrift } from '../confetti-drift.js';
import { dotSizePulse } from '../dot-size-pulse.js';
import { orbitingDotClusters } from '../orbiting-dot-clusters.js';
import { sequentialDotBlink } from '../sequential-dot-blink.js';
import { jitterDotDrift } from '../jitter-dot-drift.js';
import { breathingDotRings } from '../breathing-dot-rings.js';

// Batch 66 — Dots & Spots family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic66: PatternGenerator[] = [
  rippleWaveDots,
  dotTwinkle,
  confettiDrift,
  dotSizePulse,
  orbitingDotClusters,
  sequentialDotBlink,
  jitterDotDrift,
  breathingDotRings,
];
