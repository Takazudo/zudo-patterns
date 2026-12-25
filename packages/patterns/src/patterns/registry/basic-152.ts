// Batch 152 — Structure +20 (epic pgen#2956): Tessellations & Tilings +8 (animated).
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { tessChromaFlowWave } from '../tess-chroma-flow-wave.js';
import { tessPinwheelRotorSpin } from '../tess-pinwheel-rotor-spin.js';
import { tessPulseBreathingTiles } from '../tess-pulse-breathing-tiles.js';
import { tessGlintShimmerSweep } from '../tess-glint-shimmer-sweep.js';
import { tessPhasonFlipShuffle } from '../tess-phason-flip-shuffle.js';
import { tessSpectralHueCycle } from '../tess-spectral-hue-cycle.js';
import { tessRadialRippleRings } from '../tess-radial-ripple-rings.js';
import { tessSwirlTwistVortex } from '../tess-swirl-twist-vortex.js';

export const basic152: PatternGenerator[] = [
  tessChromaFlowWave,
  tessPinwheelRotorSpin,
  tessPulseBreathingTiles,
  tessGlintShimmerSweep,
  tessPhasonFlipShuffle,
  tessSpectralHueCycle,
  tessRadialRippleRings,
  tessSwirlTwistVortex,
];
