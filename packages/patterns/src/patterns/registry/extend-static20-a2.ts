import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { abelianSandpileMandala } from '../abelian-sandpile-mandala.js';
import { percolationClusterDots } from '../percolation-cluster-dots.js';
import { differentialGrowthMeander } from '../differential-growth-meander.js';

export const extendStatic20A2: PatternGenerator[] = [
  abelianSandpileMandala,
  percolationClusterDots,
  differentialGrowthMeander,
];
