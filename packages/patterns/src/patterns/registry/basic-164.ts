import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { guillocheShimmer } from '../guilloche-shimmer.js';
import { harmonographDampedSway } from '../harmonograph-damped-sway.js';
import { lissajousPhaseDriftMoire } from '../lissajous-phase-drift-moire.js';
import { logarithmicSpiralPulse } from '../logarithmic-spiral-pulse.js';
import { maurerRoseMorph } from '../maurer-rose-morph.js';
import { roseCurvePetalCycle } from '../rose-curve-petal-cycle.js';
import { sineInterferenceMoireDrift } from '../sine-interference-moire-drift.js';
import { spirographTraceOn } from '../spirograph-trace-on.js';

// Batch 164 — Generative +20 (epic pgen#2957): Curves & Spirographs +8 (animated).
export const basic164: PatternGenerator[] = [
  guillocheShimmer,
  harmonographDampedSway,
  lissajousPhaseDriftMoire,
  logarithmicSpiralPulse,
  maurerRoseMorph,
  roseCurvePetalCycle,
  sineInterferenceMoireDrift,
  spirographTraceOn,
];
