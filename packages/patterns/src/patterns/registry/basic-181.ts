import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ashantiGoldWeights } from '../ashanti-gold-weights.js';
import { berberTattooGlyphs } from '../berber-tattoo-glyphs.js';
import { bogolanZigzagBands } from '../bogolan-zigzag-bands.js';
import { dinkaBeadedCorset } from '../dinka-beaded-corset.js';
import { fulaniBlanketStripe } from '../fulani-blanket-stripe.js';
import { kenteAdweneasa } from '../kente-adweneasa.js';
import { kubaShoowaVelvet } from '../kuba-shoowa-velvet.js';
import { ndebeleChevronPanels } from '../ndebele-chevron-panels.js';
import { samakakaLattice } from '../samakaka-lattice.js';
import { shweshwePaisleyStamp } from '../shweshwe-paisley-stamp.js';
import { wodaabeTriangleRows } from '../wodaabe-triangle-rows.js';
import { zuluIshlanguShield } from '../zulu-ishlangu-shield.js';

// Batch 181 — african-tribal static motifs (pgen#2994). Twelve textile/craft patterns:
// Asante goldweights, Berber tattoo glyphs, Bògòlanfini zigzags, Dinka beaded corset,
// Fulani blanket stripe, Kente adweneasa, Kuba Shoowa velvet, Ndebele chevron panels,
// Angolan samakaka lattice, Shweshwe paisley stamp, Wodaabe triangle rows, Zulu shield.
export const basic181: PatternGenerator[] = [
  ashantiGoldWeights,
  berberTattooGlyphs,
  bogolanZigzagBands,
  dinkaBeadedCorset,
  fulaniBlanketStripe,
  kenteAdweneasa,
  kubaShoowaVelvet,
  ndebeleChevronPanels,
  samakakaLattice,
  shweshwePaisleyStamp,
  wodaabeTriangleRows,
  zuluIshlanguShield,
];
