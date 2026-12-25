import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { halftoneDotPulse } from '../halftone-dot-pulse.js';
import { ditherDrift } from '../dither-drift.js';
import { risoJitter } from '../riso-jitter.js';
import { halftoneSweep } from '../halftone-sweep.js';
import { cmykRosetteSpin } from '../cmyk-rosette-spin.js';
import { screentoneWave } from '../screentone-wave.js';
import { dotGainBloom } from '../dot-gain-bloom.js';
import { errorDiffusionMarch } from '../error-diffusion-march.js';
import { lineScreenRoll } from '../line-screen-roll.js';

// Batch 96 — Print, Halftone & Dither family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic96: PatternGenerator[] = [
  halftoneDotPulse,
  ditherDrift,
  risoJitter,
  halftoneSweep,
  cmykRosetteSpin,
  screentoneWave,
  dotGainBloom,
  errorDiffusionMarch,
  lineScreenRoll,
];
