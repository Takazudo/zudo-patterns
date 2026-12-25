import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kelvinHelmholtzBillowTrain } from '../kelvin-helmholtz-billow-train.js';
import { lagrangianDyeFold } from '../lagrangian-dye-fold.js';
import { rayleighBenardCellMap } from '../rayleigh-benard-cell-map.js';
import { taylorCouetteVortexSection } from '../taylor-couette-vortex-section.js';

/** Fluid-dynamics originals for Shader-Inspired Patterns 40, issue pgen#4978. */
export const shaderInspired40B03: PatternGenerator[] = [
  rayleighBenardCellMap,
  taylorCouetteVortexSection,
  kelvinHelmholtzBillowTrain,
  lagrangianDyeFold,
];
