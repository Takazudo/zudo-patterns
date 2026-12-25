import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { graffitiWallBurst } from '../graffiti-wall-burst.js';
import { hedgeMazeGardens } from '../hedge-maze-gardens.js';
import { mangaActionPanels } from '../manga-action-panels.js';
import { matchboxLabelWall } from '../matchbox-label-wall.js';
import { sailorKnotBoard } from '../sailor-knot-board.js';

export const creative50r3B10: PatternGenerator[] = [
  matchboxLabelWall,
  graffitiWallBurst,
  mangaActionPanels,
  hedgeMazeGardens,
  sailorKnotBoard,
];
