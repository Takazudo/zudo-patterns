import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { twillDraft } from '../twill-draft.js';
import { satinWeave } from '../satin-weave.js';
import { stockinetteKnit } from '../stockinette-knit.js';
import { garterKnit } from '../garter-knit.js';
import { cableKnit } from '../cable-knit.js';
import { ribKnit } from '../rib-knit.js';
import { waffleWeave } from '../waffle-weave.js';
import { lenoGauze } from '../leno-gauze.js';
import { terryPile } from '../terry-pile.js';
import { damaskWeave } from '../damask-weave.js';

// Batch 47 — Textile weaves & knit drafts (epic pgen#2669, Pattern Pack 200).
// Ten patterns covering twill, satin, stockinette, garter, cable, ribbing,
// waffle weave, leno gauze, terry pile, and damask reversible weave.
export const basic47: PatternGenerator[] = [
  twillDraft,
  satinWeave,
  stockinetteKnit,
  garterKnit,
  cableKnit,
  ribKnit,
  waffleWeave,
  lenoGauze,
  terryPile,
  damaskWeave,
];
