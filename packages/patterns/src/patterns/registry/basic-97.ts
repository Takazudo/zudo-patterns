import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { softRadialBloom } from '../soft-radial-bloom.js';
import { diagonalGradientPan } from '../diagonal-gradient-pan.js';
import { cornerGlowCycle } from '../corner-glow-cycle.js';
import { spotlightDrift } from '../spotlight-drift.js';
import { filmGrainWash } from '../film-grain-wash.js';
import { breathingHalo } from '../breathing-halo.js';
import { horizonGlow } from '../horizon-glow.js';
import { duotoneBreath } from '../duotone-breath.js';
import { bokehBlobDrift } from '../bokeh-blob-drift.js';
import { conicTintSweep } from '../conic-tint-sweep.js';
import { temperatureWash } from '../temperature-wash.js';

// Batch 97 — Foundations family ANIMATED parity-to-30 (basic-97).
export const basic97: PatternGenerator[] = [
  softRadialBloom,
  diagonalGradientPan,
  cornerGlowCycle,
  spotlightDrift,
  filmGrainWash,
  breathingHalo,
  horizonGlow,
  duotoneBreath,
  bokehBlobDrift,
  conicTintSweep,
  temperatureWash,
];
