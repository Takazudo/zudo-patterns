import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rhombille } from '../rhombille.js';
import { snubSquare } from '../snub-square.js';
import { trihexagonal } from '../trihexagonal.js';
import { truncatedSquare } from '../truncated-square.js';
import { elongatedTriangular } from '../elongated-triangular.js';
import { cairoPentagonal } from '../cairo-pentagonal.js';
import { floretPentagonal } from '../floret-pentagonal.js';
import { hexagonSpiral } from '../hexagon-spiral.js';
import { squareSpiralTiles } from '../square-spiral-tiles.js';
import { triangleSpiral } from '../triangle-spiral.js';
import { starTessellation } from '../star-tessellation.js';
import { octagonStar } from '../octagon-star.js';

// Batch 29 — geometric tessellations. Uniform/Archimedean tilings (rhombille,
// snub-square, trihexagonal, truncated-square, elongated-triangular), pentagonal
// tilings (Cairo, floret), spiral arrangements (hexagon/square/triangle), and
// star tessellations (6-point star-hex, octagon-star).
export const basic29: PatternGenerator[] = [
  rhombille,
  snubSquare,
  trihexagonal,
  truncatedSquare,
  elongatedTriangular,
  cairoPentagonal,
  floretPentagonal,
  hexagonSpiral,
  squareSpiralTiles,
  triangleSpiral,
  starTessellation,
  octagonStar,
];
