import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cassiniOvals } from '../cassini-ovals.js';
import { lemniscateWeave } from '../lemniscate-weave.js';
import { astroidGrid } from '../astroid-grid.js';
import { deltoidEnvelope } from '../deltoid-envelope.js';
import { epicycloidBloom } from '../epicycloid-bloom.js';
import { hypotrochoidLace } from '../hypotrochoid-lace.js';
import { cycloidArches } from '../cycloid-arches.js';
import { agnesiCurves } from '../agnesi-curves.js';
import { foliumTrefoil } from '../folium-trefoil.js';
import { conchoidComb } from '../conchoid-comb.js';

// Batch 41 — Mathematical curve families (epic pgen#2659, Pattern Pack 200). Filled by the batch-41 impl task.
export const basic41: PatternGenerator[] = [
  cassiniOvals,
  lemniscateWeave,
  astroidGrid,
  deltoidEnvelope,
  epicycloidBloom,
  hypotrochoidLace,
  cycloidArches,
  agnesiCurves,
  foliumTrefoil,
  conchoidComb,
];
