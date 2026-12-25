import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { acousticLevitationNodeDrift } from '../acoustic-levitation-node-drift.js';
import { acousticMetamaterialCells } from '../acoustic-metamaterial-cells.js';
import { nematicDirectorDefectDrift } from '../nematic-director-defect-drift.js';
import { photonicCrystalDefectWaveguide } from '../photonic-crystal-defect-waveguide.js';

/** Engineered wave-media originals for Shader-Inspired Patterns 40, issue pgen#4985. */
export const shaderInspired40B10: PatternGenerator[] = [
  acousticMetamaterialCells,
  photonicCrystalDefectWaveguide,
  nematicDirectorDefectDrift,
  acousticLevitationNodeDrift,
];
