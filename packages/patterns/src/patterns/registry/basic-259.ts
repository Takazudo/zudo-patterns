import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { concentricBandRings } from '../concentric-band-rings.js';
import { bullseyeTargetGrid } from '../bullseye-target-grid.js';
import { overlappingCircleMesh } from '../overlapping-circle-mesh.js';
import { rippleRingField } from '../ripple-ring-field.js';
import { haloRingStack } from '../halo-ring-stack.js';
import { coinRowStack } from '../coin-row-stack.js';
import { ringLatticeWeave } from '../ring-lattice-weave.js';
import { dottedRingArray } from '../dotted-ring-array.js';
import { annulusBandRings } from '../annulus-band-rings.js';
import { orbitRingCluster } from '../orbit-ring-cluster.js';
import { polkaRingGrid } from '../polka-ring-grid.js';
import { spiralCircleCoil } from '../spiral-circle-coil.js';

// Batch 259 — circles-rings +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 215 (orig 138))
export const basic259: PatternGenerator[] = [
  concentricBandRings,
  bullseyeTargetGrid,
  overlappingCircleMesh,
  rippleRingField,
  haloRingStack,
  coinRowStack,
  ringLatticeWeave,
  dottedRingArray,
  annulusBandRings,
  orbitRingCluster,
  polkaRingGrid,
  spiralCircleCoil,
];
