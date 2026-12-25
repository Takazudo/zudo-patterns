import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { girihTwelvefold } from '../girih-twelvefold.js';
import { decagramRosette } from '../decagram-rosette.js';
import { sixteenfoldKhatam } from '../sixteenfold-khatam.js';
import { ninefoldRosette } from '../ninefold-rosette.js';
import { polygonsInContact } from '../polygons-in-contact.js';
import { starCrossStrap } from '../star-cross-strap.js';
import { sevenfoldStar } from '../sevenfold-star.js';
import { muqarnasPlan } from '../muqarnas-plan.js';
import { rubElHizb } from '../rub-el-hizb.js';
import { radiatingSunburstTiles } from '../radiating-sunburst-tiles.js';

// Batch 55 — Girih & N-fold rosette extensions (epic pgen#2659, Pattern Pack 200).
export const basic55: PatternGenerator[] = [
  girihTwelvefold,
  decagramRosette,
  sixteenfoldKhatam,
  ninefoldRosette,
  polygonsInContact,
  starCrossStrap,
  sevenfoldStar,
  muqarnasPlan,
  rubElHizb,
  radiatingSunburstTiles,
];
