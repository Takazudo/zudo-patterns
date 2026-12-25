import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { shamsaRosette } from '../shamsa-rosette.js';
import { persianGereh } from '../persian-gereh.js';
import { iznikTulip } from '../iznik-tulip.js';
import { iznikCarnation } from '../iznik-carnation.js';
import { sazLeafScroll } from '../saz-leaf-scroll.js';
import { cintamani } from '../cintamani.js';
import { timuridStarTile } from '../timurid-star-tile.js';
import { safavidMedallion } from '../safavid-medallion.js';
import { nasridLattice } from '../nasrid-lattice.js';
import { kashanArabesque } from '../kashan-arabesque.js';

// Batch 205 — Asian Pattern Pack: islamic-arabesque +10 static
export const basic205: PatternGenerator[] = [
  shamsaRosette,
  persianGereh,
  iznikTulip,
  iznikCarnation,
  sazLeafScroll,
  cintamani,
  timuridStarTile,
  safavidMedallion,
  nasridLattice,
  kashanArabesque,
];
