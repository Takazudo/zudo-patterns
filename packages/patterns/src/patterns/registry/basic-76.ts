import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { truchetCurrentFlow } from '../truchet-current-flow.js';
import { mazeDrawOn } from '../maze-draw-on.js';
import { truchetTileSpin } from '../truchet-tile-spin.js';
import { pathPulseTravel } from '../path-pulse-travel.js';
import { truchetColorFlow } from '../truchet-color-flow.js';
import { mazeWanderWalker } from '../maze-wander-walker.js';
import { labyrinthBreatheRing } from '../labyrinth-breathe-ring.js';
import { pipeMazeSweep } from '../pipe-maze-sweep.js';

// Batch 76 — Mazes, Truchet & Paths family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic76: PatternGenerator[] = [
  truchetCurrentFlow,
  mazeDrawOn,
  truchetTileSpin,
  pathPulseTravel,
  truchetColorFlow,
  mazeWanderWalker,
  labyrinthBreatheRing,
  pipeMazeSweep,
];
