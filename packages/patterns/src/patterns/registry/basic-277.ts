// Batch 277 — dots-spots +5 (animated)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { dotColorCycleGrid } from '../dot-color-cycle-grid.js';
import { radialDotRipplePulse } from '../radial-dot-ripple-pulse.js';
import { checkerDotBlink } from '../checker-dot-blink.js';
import { wanderingDotDrift } from '../wandering-dot-drift.js';
import { scatterDotTwinkleWave } from '../scatter-dot-twinkle-wave.js';

export const basic277: PatternGenerator[] = [
  dotColorCycleGrid,
  radialDotRipplePulse,
  checkerDotBlink,
  wanderingDotDrift,
  scatterDotTwinkleWave,
];
