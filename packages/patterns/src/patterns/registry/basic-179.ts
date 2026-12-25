import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ablaqVoussoir } from '../ablaq-voussoir.js';
import { eightfoldKhatimBand } from '../eightfold-khatim-band.js';
import { fourteenfoldRosette } from '../fourteenfold-rosette.js';
import { interlacedOctagonTile } from '../interlaced-octagon-tile.js';
import { knottedTessellation } from '../knotted-tessellation.js';
import { mocarabeCells } from '../mocarabe-cells.js';
import { muqarnasSquinch } from '../muqarnas-squinch.js';
import { piercedJaliStar } from '../pierced-jali-star.js';
import { radialGirihBurst } from '../radial-girih-burst.js';
import { sebkaNet } from '../sebka-net.js';
import { squareKuficWeave } from '../square-kufic-weave.js';
import { starAndCrossField } from '../star-and-cross-field.js';

// Batch 179 — Islamic & Arabesque family STATIC (basic-179). 12 static patterns.
export const basic179: PatternGenerator[] = [
  ablaqVoussoir,
  eightfoldKhatimBand,
  fourteenfoldRosette,
  interlacedOctagonTile,
  knottedTessellation,
  mocarabeCells,
  muqarnasSquinch,
  piercedJaliStar,
  radialGirihBurst,
  sebkaNet,
  squareKuficWeave,
  starAndCrossField,
];
