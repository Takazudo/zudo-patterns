import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kubaCloth } from '../kuba-cloth.js';
import { adinkraStamp } from '../adinkra-stamp.js';
import { ndebeleGables } from '../ndebele-gables.js';
import { shweshweDiscs } from '../shweshwe-discs.js';
import { tribalChevron } from '../tribal-chevron.js';
import { zuluTriangles } from '../zulu-triangles.js';
import { berberDiamonds } from '../berber-diamonds.js';
import { ashantiWeave } from '../ashanti-weave.js';
import { dogonGrid } from '../dogon-grid.js';
import { mancalaRows } from '../mancala-rows.js';
import { mudclothSymbols } from '../mudcloth-symbols.js';
import { kenteBlock } from '../kente-block.js';

// Batch 19 — African / tribal textile. Twelve static heritage patterns:
// Kuba raffia mazes, Adinkra stamps, Ndebele gables, shweshwe discs, tribal
// chevrons, Zulu beadwork triangles, Berber diamonds, Ashanti weave, Dogon
// figures, mancala boards, bogolan mudcloth symbols, and kente strip blocks.
export const basic19: PatternGenerator[] = [
  kubaCloth,
  adinkraStamp,
  ndebeleGables,
  shweshweDiscs,
  tribalChevron,
  zuluTriangles,
  berberDiamonds,
  ashantiWeave,
  dogonGrid,
  mancalaRows,
  mudclothSymbols,
  kenteBlock,
];
