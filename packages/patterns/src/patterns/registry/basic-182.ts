import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kenteShuttleMarch } from '../kente-shuttle-march.js';
import { ndebeleWallStep } from '../ndebele-wall-step.js';
import { bogolanMudWash } from '../bogolan-mud-wash.js';
import { samakakaZigzagDrift } from '../samakaka-zigzag-drift.js';
import { adinkraRingPulse } from '../adinkra-ring-pulse.js';
import { kubaRaffiaMarch } from '../kuba-raffia-march.js';
import { tuaregCrossGrid } from '../tuareg-cross-grid.js';
import { maasaiBeadRows } from '../maasai-bead-rows.js';

// Batch 182 — Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995:
// african-tribal +8 ANIMATED twins (GLSL .frag + CPU generate()).
export const basic182: PatternGenerator[] = [
  kenteShuttleMarch,
  ndebeleWallStep,
  bogolanMudWash,
  samakakaZigzagDrift,
  adinkraRingPulse,
  kubaRaffiaMarch,
  tuaregCrossGrid,
  maasaiBeadRows,
];
