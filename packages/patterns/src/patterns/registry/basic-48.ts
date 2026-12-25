import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { greekPalmette } from '../greek-palmette.js';
import { acanthusScroll } from '../acanthus-scroll.js';
import { byzantineRoundel } from '../byzantine-roundel.js';
import { opusSectile } from '../opus-sectile.js';
import { mughalJali } from '../mughal-jali.js';
import { mughalButa } from '../mughal-buta.js';
import { talaveraTile } from '../talavera-tile.js';
import { azulejoQuatrefoil } from '../azulejo-quatrefoil.js';
import { romanGuilloche } from '../roman-guilloche.js';
import { cosmatesqueRoundel } from '../cosmatesque-roundel.js';

// Batch 48 — World heritage ornament (epic pgen#2659, Pattern Pack 200).
export const basic48: PatternGenerator[] = [
  greekPalmette,
  acanthusScroll,
  byzantineRoundel,
  opusSectile,
  mughalJali,
  mughalButa,
  talaveraTile,
  azulejoQuatrefoil,
  romanGuilloche,
  cosmatesqueRoundel,
];
