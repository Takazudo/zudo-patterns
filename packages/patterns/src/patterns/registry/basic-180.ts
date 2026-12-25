import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { decagramRadiancePulse } from '../decagram-radiance-pulse.js';
import { kuficBandMarch } from '../kufic-band-march.js';
import { eightfoldKnotDrift } from '../eightfold-knot-drift.js';
import { tessellatedLatticeFlow } from '../tessellated-lattice-flow.js';
import { crescentRippleRings } from '../crescent-ripple-rings.js';
import { zelligeMosaicShift } from '../zellige-mosaic-shift.js';
import { sebkaDiaperScroll } from '../sebka-diaper-scroll.js';
import { quatrefoilBloomCycle } from '../quatrefoil-bloom-cycle.js';

// Batch 180 — islamic-arabesque +8 animated (Cultural Patterns +20 Wave 5, pgen#2993).
export const basic180: PatternGenerator[] = [
  decagramRadiancePulse,
  kuficBandMarch,
  eightfoldKnotDrift,
  tessellatedLatticeFlow,
  crescentRippleRings,
  zelligeMosaicShift,
  sebkaDiaperScroll,
  quatrefoilBloomCycle,
];
