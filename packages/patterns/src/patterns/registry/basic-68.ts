import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { checkShiftSlide } from '../check-shift-slide.js';
import { checkColorSwapPulse } from '../check-color-swap-pulse.js';
import { checkWaveWarp } from '../check-wave-warp.js';
import { checkMarchingDiagonal } from '../check-marching-diagonal.js';
import { checkBreathingScale } from '../check-breathing-scale.js';
import { checkShimmer } from '../check-shimmer.js';
import { ginghamFadeCycle } from '../gingham-fade-cycle.js';
import { checkTwinkleSquares } from '../check-twinkle-squares.js';
import { tartanSlide } from '../tartan-slide.js';
import { argylePulseGlow } from '../argyle-pulse-glow.js';

// Batch 68 — Checks & Plaids family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic68: PatternGenerator[] = [
  checkShiftSlide,
  checkColorSwapPulse,
  checkWaveWarp,
  checkMarchingDiagonal,
  checkBreathingScale,
  checkShimmer,
  ginghamFadeCycle,
  checkTwinkleSquares,
  tartanSlide,
  argylePulseGlow,
];
