import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { opusReticulatumWall } from '../opus-reticulatum-wall.js';
import { deadEndPruningMaze } from '../dead-end-pruning-maze.js';

export const extendStatic20V3A2: PatternGenerator[] = [opusReticulatumWall, deadEndPruningMaze];
