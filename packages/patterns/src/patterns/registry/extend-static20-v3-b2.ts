import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { weairePhelanCellAtlas } from '../weaire-phelan-cell-atlas.js';
import { featherBarbuleZipper } from '../feather-barbule-zipper.js';
import { poggendorffOcclusionGrid } from '../poggendorff-occlusion-grid.js';

export const extendStatic20V3B2: PatternGenerator[] = [
  weairePhelanCellAtlas,
  featherBarbuleZipper,
  poggendorffOcclusionGrid,
];
