import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { driftingPerlinHaze } from '../drifting-perlin-haze.js';
import { ridgedRavineScroll } from '../ridged-ravine-scroll.js';

// Batch 117 — Noise, Flow & Marble family ANIMATED parity-to-30 (epic pgen#2808).
export const basic117: PatternGenerator[] = [
  driftingPerlinHaze,
  ridgedRavineScroll,
];
