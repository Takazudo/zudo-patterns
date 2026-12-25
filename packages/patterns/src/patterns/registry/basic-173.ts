import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { isoBlockStairs } from '../iso-block-stairs.js';
import { cubeStackTowers } from '../cube-stack-towers.js';
import { pyramidReliefGrid } from '../pyramid-relief-grid.js';
import { voxelColumnField } from '../voxel-column-field.js';
import { terraceContourSteps } from '../terrace-contour-steps.js';
import { longShadowTiles } from '../long-shadow-tiles.js';
import { extrudeBarBlocks } from '../extrude-bar-blocks.js';
import { papercutLayers } from '../papercut-layers.js';
import { anaglyphDepthShards } from '../anaglyph-depth-shards.js';
import { duneReliefBands } from '../dune-relief-bands.js';
import { quiltedPuffGrid } from '../quilted-puff-grid.js';
import { stepwellPit } from '../stepwell-pit.js';

// Batch 173 — three-d-dimensional +12 (static): isometric/voxel extrusions,
// stepped terraces, false-extrusion long-shadow, relief dunes/quilt, papercut
// layers, anaglyph depth shards, stepwell pits.
export const basic173: PatternGenerator[] = [
  isoBlockStairs,
  cubeStackTowers,
  pyramidReliefGrid,
  voxelColumnField,
  terraceContourSteps,
  longShadowTiles,
  extrudeBarBlocks,
  papercutLayers,
  anaglyphDepthShards,
  duneReliefBands,
  quiltedPuffGrid,
  stepwellPit,
];
