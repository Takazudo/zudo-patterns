import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { polarGrid } from '../polar-grid.js';
import { logGrid } from '../log-grid.js';

// Batch 62 — Grids & Lattices family gap-fill (epic pgen#2800). Patterns added in Wave 2.
export const basic62: PatternGenerator[] = [
  polarGrid,
  logGrid,
];
