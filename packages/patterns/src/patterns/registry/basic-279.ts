// Batch 279 — zigzag-chevron +5 (animated)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { zigzagMarchingVee } from '../zigzag-marching-vee.js';
import { chevronRippleCascade } from '../chevron-ripple-cascade.js';
import { herringboneShiftWeave } from '../herringbone-shift-weave.js';
import { arrowStreamFlow } from '../arrow-stream-flow.js';
import { flameStitchPulseGlow } from '../flame-stitch-pulse-glow.js';

export const basic279: PatternGenerator[] = [
  zigzagMarchingVee,
  chevronRippleCascade,
  herringboneShiftWeave,
  arrowStreamFlow,
  flameStitchPulseGlow,
];
