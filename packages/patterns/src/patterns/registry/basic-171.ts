import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { moireRadialRings } from '../moire-radial-rings.js';
import { cafeWallStagger } from '../cafe-wall-stagger.js';
import { bulgeDotGrid } from '../bulge-dot-grid.js';
import { twistSquareVortex } from '../twist-square-vortex.js';
import { fraserSpiralBands } from '../fraser-spiral-bands.js';
import { scintillatingDotMesh } from '../scintillating-dot-mesh.js';
import { nestedRotatingFrames } from '../nested-rotating-frames.js';
import { heringRadialBow } from '../hering-radial-bow.js';
import { zollnerHatchTilt } from '../zollner-hatch-tilt.js';
import { wavyCheckerWarp } from '../wavy-checker-warp.js';
import { opArtConcentricShift } from '../op-art-concentric-shift.js';
import { ehrensteinCrossGrid } from '../ehrenstein-cross-grid.js';

// Batch 171 — Optical Illusions static pack (epic pgen#2958, sub pgen#2983): moiré / café-wall /
// bulge-twist / Fraser / scintillating / nested-frames / Hering-Zöllner / wavy-checker.
export const basic171: PatternGenerator[] = [
  moireRadialRings,
  cafeWallStagger,
  bulgeDotGrid,
  twistSquareVortex,
  fraserSpiralBands,
  scintillatingDotMesh,
  nestedRotatingFrames,
  heringRadialBow,
  zollnerHatchTilt,
  wavyCheckerWarp,
  opArtConcentricShift,
  ehrensteinCrossGrid,
];
