import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { gyroidSlice } from '../gyroid-slice.js';
import { schwarzPSlice } from '../schwarz-p-slice.js';
import { neoviusSlice } from '../neovius-slice.js';
import { gyroidTwist } from '../gyroid-twist.js';
import { latticeIso } from '../lattice-iso.js';

// Batch 35 — minimal-surface iso slices (epic pgen#2637). Animated z-slices of triply
// periodic implicit surfaces (gyroid / Schwarz-P / Neovius / twist / lattice).
export const basic35: PatternGenerator[] = [
  gyroidSlice,
  schwarzPSlice,
  neoviusSlice,
  gyroidTwist,
  latticeIso,
];
