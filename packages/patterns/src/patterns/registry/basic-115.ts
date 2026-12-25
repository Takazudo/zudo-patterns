import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

import { parquetBlockRotate } from '../parquet-block-rotate.js';
import { hexShimmerCascade } from '../hex-shimmer-cascade.js';
import { brickCourseRoll } from '../brick-course-roll.js';

// Batch 115 — Bricks, Tiles & Mosaic family ANIMATED parity-to-30 (basic-115).
export const basic115: PatternGenerator[] = [
  parquetBlockRotate,
  hexShimmerCascade,
  brickCourseRoll,
];
