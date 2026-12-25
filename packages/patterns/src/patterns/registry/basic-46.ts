import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { doyleSpiral } from '../doyle-spiral.js';
import { fordCircles } from '../ford-circles.js';
import { steinerChain } from '../steiner-chain.js';
import { descartesCuartet } from '../descartes-quartet.js';
import { hexDiscPack } from '../hex-disc-pack.js';
import { spherePackSlice } from '../sphere-pack-slice.js';
import { discGradientPack } from '../disc-gradient-pack.js';
import { tangentFroth } from '../tangent-froth.js';
import { concentricRingPack } from '../concentric-ring-pack.js';
import { coinPacking } from '../coin-packing.js';

// Batch 46 — Circle & disc packing variants (epic pgen#2659, Pattern Pack 200).
export const basic46: PatternGenerator[] = [
  doyleSpiral,
  fordCircles,
  steinerChain,
  descartesCuartet,
  hexDiscPack,
  spherePackSlice,
  discGradientPack,
  tangentFroth,
  concentricRingPack,
  coinPacking,
];
