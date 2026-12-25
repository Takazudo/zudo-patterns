import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { frameTunnel } from '../frame-tunnel.js';
import { cardStackCascade } from '../card-stack-cascade.js';
import { impossibleSteps } from '../impossible-steps.js';
import { boxedRecessGrid } from '../boxed-recess-grid.js';
import { cubeShelf } from '../cube-shelf.js';

// Batch 128 — Parallax 3D static pack (epic pgen#2900): Box / Frame Recession.
export const basic128: PatternGenerator[] = [
  frameTunnel,
  cardStackCascade,
  impossibleSteps,
  boxedRecessGrid,
  cubeShelf,
];
