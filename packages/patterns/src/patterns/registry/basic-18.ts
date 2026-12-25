import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { khatimStar } from '../khatim-star.js';
import { girihStrapwork } from '../girih-strapwork.js';
import { muqarnasCells } from '../muqarnas-cells.js';
import { octagramTiling } from '../octagram-tiling.js';
import { arabesqueVine } from '../arabesque-vine.js';
import { tenPointRosette } from '../ten-point-rosette.js';
import { moorishArchGrid } from '../moorish-arch-grid.js';
import { hexaStarWeave } from '../hexa-star-weave.js';
import { interlacedBands } from '../interlaced-bands.js';
import { kuficGrid } from '../kufic-grid.js';
import { mihrabNiches } from '../mihrab-niches.js';
import { zellijStarCross } from '../zellij-star-cross.js';

// Batch 18 — Islamic / Arabesque geometry.
export const basic18: PatternGenerator[] = [
  khatimStar,
  girihStrapwork,
  muqarnasCells,
  octagramTiling,
  arabesqueVine,
  tenPointRosette,
  moorishArchGrid,
  hexaStarWeave,
  interlacedBands,
  kuficGrid,
  mihrabNiches,
  zellijStarCross,
];
