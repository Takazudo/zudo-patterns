import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { sparkleTwinkle } from '../sparkle-twinkle.js';
import { sweatdropDrip } from '../sweatdrop-drip.js';
import { impactStarFlash } from '../impact-star-flash.js';
import { flashRingPulse } from '../flash-ring-pulse.js';

// Fukidashi batch #10 — 4 new ANIMATED shimmer/twinkle emanata patterns (pgen#3236).
export const extendFukidashi10: PatternGenerator[] = [
  sparkleTwinkle,
  sweatdropDrip,
  impactStarFlash,
  flashRingPulse,
];
