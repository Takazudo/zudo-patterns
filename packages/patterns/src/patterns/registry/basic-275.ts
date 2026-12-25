// Batch 275 — three-d-dimensional +6 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pyramidStudGrid } from '../pyramid-stud-grid.js';
import { isoCubeClusterPile } from '../iso-cube-cluster-pile.js';
import { beveledButtonTiles } from '../beveled-button-tiles.js';
import { extrudedHexColumns } from '../extruded-hex-columns.js';
import { zigzagStepRibbons } from '../zigzag-step-ribbons.js';
import { stackedBoxTowers } from '../stacked-box-towers.js';

export const basic275: PatternGenerator[] = [
  pyramidStudGrid,
  isoCubeClusterPile,
  beveledButtonTiles,
  extrudedHexColumns,
  zigzagStepRibbons,
  stackedBoxTowers,
];
