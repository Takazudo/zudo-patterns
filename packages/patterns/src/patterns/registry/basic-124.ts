import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { vanishingFloor } from '../vanishing-floor.js';
import { recedingTiles } from '../receding-tiles.js';
import { horizonLattice } from '../horizon-lattice.js';
import { tiltedDeck } from '../tilted-deck.js';
import { depthRows } from '../depth-rows.js';

// Batch 124 — Parallax 3D static pack (epic pgen#2900): Receding Perspective Plane.
// A motif field on a ground plane receding toward a horizon — rows shrink and
// converge going "back" with foreshortening (near rows tall/wide, far rows
// compressed). Center-anchored coordinate-scale granularity for clean zoom.
export const basic124: PatternGenerator[] = [
  vanishingFloor,
  recedingTiles,
  horizonLattice,
  tiltedDeck,
  depthRows,
];
