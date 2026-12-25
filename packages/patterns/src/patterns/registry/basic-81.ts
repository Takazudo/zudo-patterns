import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { voronoiDrift } from '../voronoi-drift.js';
import { cellPulse } from '../cell-pulse.js';
import { packingBloom } from '../packing-bloom.js';
import { cellColorFlow } from '../cell-color-flow.js';
import { voronoiShimmer } from '../voronoi-shimmer.js';
import { rippleBloomCells } from '../ripple-bloom-cells.js';
import { crystalGrow } from '../crystal-grow.js';
import { foamJostle } from '../foam-jostle.js';

// Batch 81 — Cells, Voronoi & Packing family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic81: PatternGenerator[] = [
  voronoiDrift,
  cellPulse,
  packingBloom,
  cellColorFlow,
  voronoiShimmer,
  rippleBloomCells,
  crystalGrow,
  foamJostle,
];
