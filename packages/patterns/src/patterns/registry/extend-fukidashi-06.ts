import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { speechBalloonBreathe } from '../speech-balloon-breathe.js';
import { dialogueGridPulse } from '../dialogue-grid-pulse.js';
import { inkBalloonThrob } from '../ink-balloon-throb.js';
import { thoughtCloudSwell } from '../thought-cloud-swell.js';

// Fukidashi batch #6 — 4 ANIMATED breathing/pulsing balloon patterns (pgen#3232).
export const extendFukidashi06: PatternGenerator[] = [
  speechBalloonBreathe,
  dialogueGridPulse,
  inkBalloonThrob,
  thoughtCloudSwell,
];
