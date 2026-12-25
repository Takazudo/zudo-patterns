// Fukidashi batch #3 — static emotion balloons (×5)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { shoutBurstBalloon } from '../shout-burst-balloon.js';
import { angerSpikeBubble } from '../anger-spike-bubble.js';
import { wobbleWeakVoice } from '../wobble-weak-voice.js';
import { whisperDashedBalloon } from '../whisper-dashed-balloon.js';
import { radioSignalBalloon } from '../radio-signal-balloon.js';

export const extendFukidashi03: PatternGenerator[] = [
  shoutBurstBalloon,
  angerSpikeBubble,
  wobbleWeakVoice,
  whisperDashedBalloon,
  radioSignalBalloon,
];
