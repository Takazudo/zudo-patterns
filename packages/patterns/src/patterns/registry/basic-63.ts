import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { nestedChevron } from '../nested-chevron.js';
import { chevronArrowheads } from '../chevron-arrowheads.js';

// Batch 63 — Zigzag & Chevron family gap-fill (epic pgen#2800). Patterns added in Wave 2.
export const basic63: PatternGenerator[] = [
  nestedChevron,
  chevronArrowheads,
];
