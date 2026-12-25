import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { concentricRingGrid } from '../concentric-ring-grid.js';
import { polkaRingLattice } from '../polka-ring-lattice.js';
import { bullseyeTargetRows } from '../bullseye-target-rows.js';
import { haloRingScatter } from '../halo-ring-scatter.js';
import { dottedCircleNet } from '../dotted-circle-net.js';
import { nestedCircleStack } from '../nested-circle-stack.js';
import { ringChainLinks } from '../ring-chain-links.js';
import { circlePackingRows } from '../circle-packing-rows.js';
import { radialRingBurstGrid } from '../radial-ring-burst-grid.js';
import { donutHoleTiles } from '../donut-hole-tiles.js';
import { orbitRingBands } from '../orbit-ring-bands.js';
import { scatteredDiscField } from '../scattered-disc-field.js';

/**
 * basic-139 — circles-rings +12 (static). Twelve new static circles & rings
 * patterns (pgen#2934): a concentric ring grid, a polka ring lattice, bullseye
 * target rows, a halo ring scatter, a dotted circle net, a nested circle stack,
 * ring chain links, circle packing rows, a radial ring burst grid, donut hole
 * tiles, orbit ring bands, and a scattered disc field.
 */
export const basic139: PatternGenerator[] = [
  concentricRingGrid,
  polkaRingLattice,
  bullseyeTargetRows,
  haloRingScatter,
  dottedCircleNet,
  nestedCircleStack,
  ringChainLinks,
  circlePackingRows,
  radialRingBurstGrid,
  donutHoleTiles,
  orbitRingBands,
  scatteredDiscField,
];
