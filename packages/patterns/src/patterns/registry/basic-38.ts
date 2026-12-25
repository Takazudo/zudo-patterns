import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { orbGridBob } from '../orb-grid-bob.js';
import { orbLattice } from '../orb-lattice.js';
import { orbBubbleDome } from '../orb-bubble-dome.js';
import { orbGelBeads } from '../orb-gel-beads.js';
import { orbPlanetRings } from '../orb-planet-rings.js';

// Batch 38 — orb / sphere fields (epic pgen#2637). Analytically-shaded spheres
// (hemisphere z + Lambert/specular), no raymarch (grid/lattice/dome/beads/planets).
export const basic38: PatternGenerator[] = [
  orbGridBob,
  orbLattice,
  orbBubbleDome,
  orbGelBeads,
  orbPlanetRings,
];
