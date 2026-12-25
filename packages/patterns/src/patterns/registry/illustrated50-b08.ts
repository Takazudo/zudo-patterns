import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cassetteMixtapeGrid } from '../cassette-mixtape-grid.js';
import { jigsawPuzzlePieces } from '../jigsaw-puzzle-pieces.js';
import { pixelCreatureParade } from '../pixel-creature-parade.js';
import { postageStampSheet } from '../postage-stamp-sheet.js';
import { stationeryFlatlay } from '../stationery-flatlay.js';

export const illustrated50B08: PatternGenerator[] = [
  stationeryFlatlay,
  postageStampSheet,
  cassetteMixtapeGrid,
  pixelCreatureParade,
  jigsawPuzzlePieces,
];
