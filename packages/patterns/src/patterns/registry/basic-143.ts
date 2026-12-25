import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rippleBloomDots } from '../ripple-bloom-dots.js';
import { dotFireflyTwinkle } from '../dot-firefly-twinkle.js';
import { confettiFallDrift } from '../confetti-fall-drift.js';
import { dotPulseBreathe } from '../dot-pulse-breathe.js';
import { orbitClusterSwirl } from '../orbit-cluster-swirl.js';
import { dotBlinkSequence } from '../dot-blink-sequence.js';
import { jitterScatterDots } from '../jitter-scatter-dots.js';
import { dotRingBreath } from '../dot-ring-breath.js';

/**
 * basic-143 — dots-spots +8 (animated). Eight CPU↔GPU twin animated Dots &
 * Spots patterns (pgen#2940): ripple-wave dots, dot twinkle, confetti drift,
 * dot-size pulse, orbiting dot clusters, sequential dot blink, jitter drift,
 * and breathing dot rings.
 */
export const basic143: PatternGenerator[] = [
  rippleBloomDots,
  dotFireflyTwinkle,
  confettiFallDrift,
  dotPulseBreathe,
  orbitClusterSwirl,
  dotBlinkSequence,
  jitterScatterDots,
  dotRingBreath,
];
