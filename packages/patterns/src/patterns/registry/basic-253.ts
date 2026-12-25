import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { polkaBloomGrid } from '../polka-bloom-grid.js';
import { scatterSpotDrift } from '../scatter-spot-drift.js';
import { gradientDotHaze } from '../gradient-dot-haze.js';
import { concentricDotHalo } from '../concentric-dot-halo.js';
import { speckleSprayBurst } from '../speckle-spray-burst.js';
import { confettiTossField } from '../confetti-toss-field.js';
import { graduatedDotLadder } from '../graduated-dot-ladder.js';
import { jumboMicroDotBlend } from '../jumbo-micro-dot-blend.js';
import { ringDonutGrid } from '../ring-donut-grid.js';
import { clusteredSpotNest } from '../clustered-spot-nest.js';
import { diagonalDotTrellis } from '../diagonal-dot-trellis.js';
import { dotSizeCascade } from '../dot-size-cascade.js';

// Batch 253 — dots-spots +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 209 (orig 132))
export const basic253: PatternGenerator[] = [
  polkaBloomGrid,
  scatterSpotDrift,
  gradientDotHaze,
  concentricDotHalo,
  speckleSprayBurst,
  confettiTossField,
  graduatedDotLadder,
  jumboMicroDotBlend,
  ringDonutGrid,
  clusteredSpotNest,
  diagonalDotTrellis,
  dotSizeCascade,
];
