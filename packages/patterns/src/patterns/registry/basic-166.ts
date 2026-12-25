import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cellularMembraneBreathe } from '../cellular-membrane-breathe.js';
import { circlePackJitterBloom } from '../circle-pack-jitter-bloom.js';
import { crackedCellGlowCycle } from '../cracked-cell-glow-cycle.js';
import { delaunayEdgeFlow } from '../delaunay-edge-flow.js';
import { foamBubbleShimmer } from '../foam-bubble-shimmer.js';
import { organicCellRipple } from '../organic-cell-ripple.js';
import { voronoiCellPulse } from '../voronoi-cell-pulse.js';
import { worleyNoiseDrift } from '../worley-noise-drift.js';

// Batch 166 — Generative +20 (epic pgen#2957): Cells, Voronoi & Packing +8 (animated).
export const basic166: PatternGenerator[] = [
  cellularMembraneBreathe,
  circlePackJitterBloom,
  crackedCellGlowCycle,
  delaunayEdgeFlow,
  foamBubbleShimmer,
  organicCellRipple,
  voronoiCellPulse,
  worleyNoiseDrift,
];
