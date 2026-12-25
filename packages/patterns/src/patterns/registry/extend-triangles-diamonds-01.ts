import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triangleSubdivisionFractal } from '../triangle-subdivision-fractal.js';
import { gradientDiamondLattice } from '../gradient-diamond-lattice.js';

// extend-2 (triangles-diamonds) — 2 new STATIC patterns for the Triangles & Diamonds family.
export const extendTrianglesDiamonds01: PatternGenerator[] = [
  triangleSubdivisionFractal,
  gradientDiamondLattice,
];
