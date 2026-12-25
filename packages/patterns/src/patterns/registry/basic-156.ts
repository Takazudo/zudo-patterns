import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { truchetRiverFlow } from '../truchet-river-flow.js';
import { mazeInkReveal } from '../maze-ink-reveal.js';
import { truchetPinwheelSpin } from '../truchet-pinwheel-spin.js';
import { pathCometRunner } from '../path-comet-runner.js';
import { truchetHueDrift } from '../truchet-hue-drift.js';
import { mazeRoverTrail } from '../maze-rover-trail.js';
import { labyrinthTideRing } from '../labyrinth-tide-ring.js';
import { pipeGridScanline } from '../pipe-grid-scanline.js';

// Batch 156 — Structure +20 (epic pgen#2956): Mazes, Truchet & Paths +8 (animated).
export const basic156: PatternGenerator[] = [
  truchetRiverFlow,
  mazeInkReveal,
  truchetPinwheelSpin,
  pathCometRunner,
  truchetHueDrift,
  mazeRoverTrail,
  labyrinthTideRing,
  pipeGridScanline,
];
