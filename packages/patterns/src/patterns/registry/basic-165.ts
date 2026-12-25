import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { voronoiManhattanCells } from '../voronoi-manhattan-cells.js';
import { weightedVoronoiShards } from '../weighted-voronoi-shards.js';
import { centroidalVoronoiRelax } from '../centroidal-voronoi-relax.js';
import { worleyCellularNoise } from '../worley-cellular-noise.js';
import { delaunayMeshWeave } from '../delaunay-mesh-weave.js';
import { apollonianPack } from '../apollonian-pack.js';
import { randomCirclePack } from '../random-circle-pack.js';
import { boxPackingCells } from '../box-packing-cells.js';
import { poissonDiskScatter } from '../poisson-disk-scatter.js';
import { organicFoamBubbles } from '../organic-foam-bubbles.js';
import { crackedMudCells } from '../cracked-mud-cells.js';
import { hexCellJitter } from '../hex-cell-jitter.js';

// Batch 165 — Generative +20 (epic pgen#2957): Cells, Voronoi & Packing +12 (static).
export const basic165: PatternGenerator[] = [
  voronoiManhattanCells,
  weightedVoronoiShards,
  centroidalVoronoiRelax,
  worleyCellularNoise,
  delaunayMeshWeave,
  apollonianPack,
  randomCirclePack,
  boxPackingCells,
  poissonDiskScatter,
  organicFoamBubbles,
  crackedMudCells,
  hexCellJitter,
];
