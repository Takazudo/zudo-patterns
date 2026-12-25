import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { illusionSpinWheel } from '../illusion-spin-wheel.js';
import { driftShimmer } from '../drift-shimmer.js';
import { scintillationPulse } from '../scintillation-pulse.js';
import { moireBreathe } from '../moire-breathe.js';

// Batch 84 — Optical Illusions family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic84: PatternGenerator[] = [
  illusionSpinWheel,
  driftShimmer,
  scintillationPulse,
  moireBreathe,
];
