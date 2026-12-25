import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kirigamiSlitLattice } from '../kirigami-slit-lattice.js';
import { miuraFoldSheet } from '../miura-fold-sheet.js';
import { papelPicadoBanners } from '../papel-picado-banners.js';
import { paperQuillingCoils } from '../paper-quilling-coils.js';
import { suminagashiInkRings } from '../suminagashi-ink-rings.js';

export const creative50B02: PatternGenerator[] = [
  paperQuillingCoils,
  papelPicadoBanners,
  suminagashiInkRings,
  kirigamiSlitLattice,
  miuraFoldSheet,
];
