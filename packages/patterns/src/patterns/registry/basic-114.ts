import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triangleFlipCascade } from '../triangle-flip-cascade.js';
import { diamondLatticePulseWave } from '../diamond-lattice-pulse-wave.js';
import { cubeIllusionTumble } from '../cube-illusion-tumble.js';

// Batch 114 — Triangles & Diamonds family ANIMATED parity-to-30 gap-fill.
export const basic114: PatternGenerator[] = [
  triangleFlipCascade,
  diamondLatticePulseWave,
  cubeIllusionTumble,
];
