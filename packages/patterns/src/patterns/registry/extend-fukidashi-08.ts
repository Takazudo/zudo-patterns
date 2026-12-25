import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { shoutBurstThrob } from '../shout-burst-throb.js';
import { angerSpikeJitter } from '../anger-spike-jitter.js';
import { weakVoiceWobble } from '../weak-voice-wobble.js';
import { radioSignalFlicker } from '../radio-signal-flicker.js';

// Fukidashi batch #8 — 4 ANIMATED CPU↔GPU twins (wobble emotion).
// Open-interior outlined balloons whose emotion is carried by outline
// wobble/jitter/throb/flicker. Issue pgen#3234 / epic pgen#3226.
export const extendFukidashi08: PatternGenerator[] = [
  shoutBurstThrob,
  angerSpikeJitter,
  weakVoiceWobble,
  radioSignalFlicker,
];
