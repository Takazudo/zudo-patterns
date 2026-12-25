import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { truchetArcTangle } from '../truchet-arc-tangle.js';
import { truchetDiagonalSlash } from '../truchet-diagonal-slash.js';
import { truchetHexArc } from '../truchet-hex-arc.js';
import { truchetTriangleFan } from '../truchet-triangle-fan.js';
import { truchetQuarterWeave } from '../truchet-quarter-weave.js';
import { mazeBacktrackerWalls } from '../maze-backtracker-walls.js';
import { mazeBraidLoops } from '../maze-braid-loops.js';
import { mazePrimFrontier } from '../maze-prim-frontier.js';
import { labyrinthCretanCoil } from '../labyrinth-cretan-coil.js';
import { labyrinthRomanMosaic } from '../labyrinth-roman-mosaic.js';
import { pipeMazeCircuit } from '../pipe-maze-circuit.js';
import { weaveMazeKnot } from '../weave-maze-knot.js';

// Batch 155 — Structure +20 (epic pgen#2956): Mazes, Truchet & Paths +12 (static).
export const basic155: PatternGenerator[] = [
  truchetArcTangle,
  truchetDiagonalSlash,
  truchetHexArc,
  truchetTriangleFan,
  truchetQuarterWeave,
  mazeBacktrackerWalls,
  mazeBraidLoops,
  mazePrimFrontier,
  labyrinthCretanCoil,
  labyrinthRomanMosaic,
  pipeMazeCircuit,
  weaveMazeKnot,
];
