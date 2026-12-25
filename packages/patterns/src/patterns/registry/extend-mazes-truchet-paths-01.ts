// extend-2 — mazes-truchet-paths +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { truchetNestedSquare } from '../truchet-nested-square.js';
import { mazeSpiralCorridors } from '../maze-spiral-corridors.js';

export const extendMazesTruchetPaths01: PatternGenerator[] = [
  truchetNestedSquare,
  mazeSpiralCorridors,
];
