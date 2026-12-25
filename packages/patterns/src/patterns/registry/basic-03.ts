import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { gridSquare } from '../grid-square.js';
import { graphPaper } from '../graph-paper.js';
import { windowpane } from '../windowpane.js';
import { gridDiagonal } from '../grid-diagonal.js';
import { crosshatch } from '../crosshatch.js';
import { dottedGrid } from '../dotted-grid.js';
import { gridDash } from '../grid-dash.js';
import { ruledLines } from '../ruled-lines.js';

export const basic03: PatternGenerator[] = [
  gridSquare,
  graphPaper,
  windowpane,
  gridDiagonal,
  crosshatch,
  dottedGrid,
  gridDash,
  ruledLines,
];
