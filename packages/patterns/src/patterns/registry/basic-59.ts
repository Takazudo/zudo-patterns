import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ribbonTangle } from '../ribbon-tangle.js';
import { staticMetaballs } from '../static-metaballs.js';
import { truchetTriangle } from '../truchet-triangle.js';
import { smithTruchet } from '../smith-truchet.js';
import { hexTruchet } from '../hex-truchet.js';
import { blobDrift } from '../blob-drift.js';
import { splineWeave } from '../spline-weave.js';
import { isoContourAbstract } from '../iso-contour-abstract.js';
import { particleTrails } from '../particle-trails.js';
import { randomWalkTangle } from '../random-walk-tangle.js';

// Batch 59 — Abstract generative (epic pgen#2681, Pattern Pack 200). Ribbon tangles,
// metaballs, Truchet variants (triangle, Smith, hex), blob drift, spline weave,
// iso-contour fill, particle trails, and random walk tangle.
export const basic59: PatternGenerator[] = [
  ribbonTangle,
  staticMetaballs,
  truchetTriangle,
  smithTruchet,
  hexTruchet,
  blobDrift,
  splineWeave,
  isoContourAbstract,
  particleTrails,
  randomWalkTangle,
];
