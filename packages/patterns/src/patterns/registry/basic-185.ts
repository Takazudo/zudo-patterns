import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { carolingianPlaitwork } from '../carolingian-plaitwork.js';
import { celticMazeBorder } from '../celtic-maze-border.js';
import { doubleSpiralNewgrange } from '../double-spiral-newgrange.js';
import { keyPatternFret } from '../key-pattern-fret.js';
import { mammenFoliage } from '../mammen-foliage.js';
import { pictsZRod } from '../picts-z-rod.js';
import { ringerikeTendril } from '../ringerike-tendril.js';
import { urnesBeastInterlace } from '../urnes-beast-interlace.js';
import { osebergGrippingBeast } from '../oseberg-gripping-beast.js';
import { dragestilScrollwork } from '../dragestil-scrollwork.js';
import { triskeleTile } from '../triskele-tile.js';
import { stepFretMeander } from '../step-fret-meander.js';

// Batch 185 — celtic-nordic static family (pgen#2998). Insular Celtic + Norse/Viking
// ornament: plaitwork, key-fret mazes, Newgrange double spirals, Mammen/Ringerike
// foliage, Pictish Z-rods, Urnes/Oseberg beast interlace, dragestil scrolls,
// triskeles, and Greek-key meanders.
export const basic185: PatternGenerator[] = [
  carolingianPlaitwork,
  celticMazeBorder,
  doubleSpiralNewgrange,
  keyPatternFret,
  mammenFoliage,
  pictsZRod,
  ringerikeTendril,
  urnesBeastInterlace,
  osebergGrippingBeast,
  dragestilScrollwork,
  triskeleTile,
  stepFretMeander,
];
