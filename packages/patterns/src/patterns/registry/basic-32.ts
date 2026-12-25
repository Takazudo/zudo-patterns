import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { isoCubeWave } from '../iso-cube-wave.js';
import { isoPyramidField } from '../iso-pyramid-field.js';
import { isoHexPrisms } from '../iso-hex-prisms.js';
import { isoSteppedTerraces } from '../iso-stepped-terraces.js';
import { isoTowerCity } from '../iso-tower-city.js';

// Batch 32 — isometric extruded fields (epic pgen#2637). Per-cell extruded cubes/
// pyramids/hex-prisms/terraces/towers, 3-face shaded, heights ride a wave.
export const basic32: PatternGenerator[] = [
  isoCubeWave,
  isoPyramidField,
  isoHexPrisms,
  isoSteppedTerraces,
  isoTowerCity,
];
