import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { dryBrushPlaid } from '../dry-brush-plaid.js';
import { ensoBrushRings } from '../enso-brush-rings.js';
import { gouacheDabFoliage } from '../gouache-dab-foliage.js';
import { inkSplatterBursts } from '../ink-splatter-bursts.js';
import { sumiBrushSweeps } from '../sumi-brush-sweeps.js';

export const illustrated50B01: PatternGenerator[] = [
  sumiBrushSweeps,
  dryBrushPlaid,
  inkSplatterBursts,
  ensoBrushRings,
  gouacheDabFoliage,
];
