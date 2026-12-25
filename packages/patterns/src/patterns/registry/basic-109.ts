import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triquetraSpin } from '../triquetra-spin.js';
import { celticSpiralCurrent } from '../celtic-spiral-current.js';
import { runicBandShimmer } from '../runic-band-shimmer.js';
import { fairIsleDrift } from '../fair-isle-drift.js';
import { nordicStarFlicker } from '../nordic-star-flicker.js';
import { valknutWheelTurn } from '../valknut-wheel-turn.js';
import { vikingKnotWeaveFlow } from '../viking-knot-weave-flow.js';

// Batch 109 — Celtic & Nordic family ANIMATED parity-to-30 (epic pgen#2808).
export const basic109: PatternGenerator[] = [
  triquetraSpin,
  celticSpiralCurrent,
  runicBandShimmer,
  fairIsleDrift,
  nordicStarFlicker,
  valknutWheelTurn,
  vikingKnotWeaveFlow,
];
