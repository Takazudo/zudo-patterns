import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { polkaPulseGrid } from '../polka-pulse-grid.js';
import { dotThrobLattice } from '../dot-throb-lattice.js';
import { scatterDriftField } from '../scatter-drift-field.js';
import { rippleDotGrid } from '../ripple-dot-grid.js';
import { blinkDotArray } from '../blink-dot-array.js';
import { dotWaveSweep } from '../dot-wave-sweep.js';
import { growingSpotBloom } from '../growing-spot-bloom.js';
import { orbitingDotRings } from '../orbiting-dot-rings.js';

// Batch 263 — dots-spots +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 219 (orig 132))
export const basic263: PatternGenerator[] = [
  polkaPulseGrid,
  dotThrobLattice,
  scatterDriftField,
  rippleDotGrid,
  blinkDotArray,
  dotWaveSweep,
  growingSpotBloom,
  orbitingDotRings,
];
