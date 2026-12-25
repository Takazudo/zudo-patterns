import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { papercutHills } from '../papercut-hills.js';
import { stackedArches } from '../stacked-arches.js';
import { terraceSteps } from '../terrace-steps.js';
import { cutoutCanyon } from '../cutout-canyon.js';
import { ridgeLayers } from '../ridge-layers.js';

// Batch 125 — Parallax 3D static pack (epic pgen#2900): Layered Papercut Relief.
export const basic125: PatternGenerator[] = [
  papercutHills,
  stackedArches,
  terraceSteps,
  cutoutCanyon,
  ridgeLayers,
];
