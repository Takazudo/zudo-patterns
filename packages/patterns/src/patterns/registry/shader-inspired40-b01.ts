import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { lenticularPaletteFlip } from '../lenticular-palette-flip.js';
import { microprismFoilSweep } from '../microprism-foil-sweep.js';
import { nacreGrowthTerraces } from '../nacre-growth-terraces.js';
import { retroreflectiveBeadSheet } from '../retroreflective-bead-sheet.js';

export const shaderInspired40B01: PatternGenerator[] = [
  nacreGrowthTerraces,
  retroreflectiveBeadSheet,
  lenticularPaletteFlip,
  microprismFoilSweep,
];
