import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { truchetTideFlip } from '../truchet-tide-flip.js';
import { mazeGlowTrace } from '../maze-glow-trace.js';
import { labyrinthSparkRun } from '../labyrinth-spark-run.js';
import { hexTruchetShimmer } from '../hex-truchet-shimmer.js';
import { pipeMazePulse } from '../pipe-maze-pulse.js';

// Batch 111 — Mazes, Truchet & Paths family ANIMATED parity-to-30 (basic-111).
export const basic111: PatternGenerator[] = [
  truchetTideFlip,
  mazeGlowTrace,
  labyrinthSparkRun,
  hexTruchetShimmer,
  pipeMazePulse,
];
