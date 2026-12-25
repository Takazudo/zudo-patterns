// Batch 267 — zigzag-chevron +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 223 (orig 136))
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chevronMarchAdvance } from '../chevron-march-advance.js';
import { zigzagScrollDrift } from '../zigzag-scroll-drift.js';
import { chevronSweepBeam } from '../chevron-sweep-beam.js';
import { flameStitchDrift } from '../flame-stitch-drift.js';
import { peakPulseBloom } from '../peak-pulse-bloom.js';
import { zigzagWaveRipple } from '../zigzag-wave-ripple.js';
import { slidingSawtoothBands } from '../sliding-sawtooth-bands.js';
import { chevronColorCycle } from '../chevron-color-cycle.js';

export const basic267: PatternGenerator[] = [
  chevronMarchAdvance,
  zigzagScrollDrift,
  chevronSweepBeam,
  flameStitchDrift,
  peakPulseBloom,
  zigzagWaveRipple,
  slidingSawtoothBands,
  chevronColorCycle,
];
