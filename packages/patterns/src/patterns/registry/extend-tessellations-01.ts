import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kisrhombille } from '../kisrhombille.js';
import { prismaticPentagonTiling } from '../prismatic-pentagon-tiling.js';

// extend-2 (tessellations) — 2 new STATIC patterns for the Tessellations & Tilings family.
export const extendTessellations01: PatternGenerator[] = [
  kisrhombille,
  prismaticPentagonTiling,
];
