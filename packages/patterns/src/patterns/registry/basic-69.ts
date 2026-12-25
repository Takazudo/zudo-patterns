import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triangleFlipGrid } from '../triangle-flip-grid.js';
import { pulsingDiamondGrid } from '../pulsing-diamond-grid.js';
import { triangleWaveGrid } from '../triangle-wave-grid.js';
import { diamondColorCycle } from '../diamond-color-cycle.js';
import { marchingTriangleRows } from '../marching-triangle-rows.js';
import { breathingNestedDiamonds } from '../breathing-nested-diamonds.js';
import { kaleidoTriangleShimmer } from '../kaleido-triangle-shimmer.js';
import { twinkleDiamondField } from '../twinkle-diamond-field.js';
import { slidingDiamondStripes } from '../sliding-diamond-stripes.js';

// Batch 69 — Triangles & Diamonds family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic69: PatternGenerator[] = [
  triangleFlipGrid,
  pulsingDiamondGrid,
  triangleWaveGrid,
  diamondColorCycle,
  marchingTriangleRows,
  breathingNestedDiamonds,
  kaleidoTriangleShimmer,
  twinkleDiamondField,
  slidingDiamondStripes,
];
