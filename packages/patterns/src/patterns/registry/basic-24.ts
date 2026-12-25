import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { labyrinthClassical } from '../labyrinth-classical.js';
import { pcbPads } from '../pcb-pads.js';
import { qrBlocks } from '../qr-blocks.js';
import { digitalRain } from '../digital-rain.js';
import { hexCircuit } from '../hex-circuit.js';
import { pipeMaze } from '../pipe-maze.js';
import { microMaze } from '../micro-maze.js';
import { busRoutes } from '../bus-routes.js';
import { nodeNetwork } from '../node-network.js';
import { binaryStream } from '../binary-stream.js';
import { solderGrid } from '../solder-grid.js';
import { truchetMaze } from '../truchet-maze.js';

// Batch 24 — maze / circuit / digital theme.
export const basic24: PatternGenerator[] = [
  labyrinthClassical,
  pcbPads,
  qrBlocks,
  digitalRain,
  hexCircuit,
  pipeMaze,
  microMaze,
  busRoutes,
  nodeNetwork,
  binaryStream,
  solderGrid,
  truchetMaze,
];
