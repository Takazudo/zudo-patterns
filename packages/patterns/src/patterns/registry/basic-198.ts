import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { marbleVeinDrift } from '../marble-vein-drift.js';
import { crystalGrowFacets } from '../crystal-grow-facets.js';
import { geodeShimmerRings } from '../geode-shimmer-rings.js';
import { stainedGlassLightShift } from '../stained-glass-light-shift.js';
import { agateBandDrift } from '../agate-band-drift.js';
import { prismRefractionSweep } from '../prism-refraction-sweep.js';
import { quartzSparkle } from '../quartz-sparkle.js';
import { terrazzoSettle } from '../terrazzo-settle.js';

// Batch 198 — stone-crystal-glass +8 (animated) (epic pgen#2960)
export const basic198: PatternGenerator[] = [
  marbleVeinDrift,
  crystalGrowFacets,
  geodeShimmerRings,
  stainedGlassLightShift,
  agateBandDrift,
  prismRefractionSweep,
  quartzSparkle,
  terrazzoSettle,
];
