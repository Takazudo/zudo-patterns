import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { dragonFoldShimmer } from '../dragon-fold-shimmer.js';
import { fractalBranchGlint } from '../fractal-branch-glint.js';
import { hTreeRadialThrob } from '../h-tree-radial-throb.js';
import { kochEdgeBloom } from '../koch-edge-bloom.js';
import { lsystemFernFurl } from '../lsystem-fern-furl.js';
import { pythagorasCanopyBreathe } from '../pythagoras-canopy-breathe.js';
import { recursiveSquareSpiralDrift } from '../recursive-square-spiral-drift.js';
import { sierpinskiSpinCascade } from '../sierpinski-spin-cascade.js';

// Batch 162 — Generative +20 (epic pgen#2957): Fractals & L-Systems +8 (animated).
export const basic162: PatternGenerator[] = [
  dragonFoldShimmer,
  fractalBranchGlint,
  hTreeRadialThrob,
  kochEdgeBloom,
  lsystemFernFurl,
  pythagorasCanopyBreathe,
  recursiveSquareSpiralDrift,
  sierpinskiSpinCascade,
];
