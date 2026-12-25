// Batch 256 — triangles-diamonds +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 212 (orig 135))
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { triangleTilingRows } from '../triangle-tiling-rows.js';
import { harlequinDiamondTiling } from '../harlequin-diamond-tiling.js';
import { diamondGridWeave } from '../diamond-grid-weave.js';
import { triangleTessellationFlip } from '../triangle-tessellation-flip.js';
import { kiteTileMosaic } from '../kite-tile-mosaic.js';
import { diamondLatticeCross } from '../diamond-lattice-cross.js';
import { halfTriangleBlockTile } from '../half-triangle-block-tile.js';
import { nestedTriangleRings } from '../nested-triangle-rings.js';
import { triangleDiamondBand } from '../triangle-diamond-band.js';
import { argyleDiamondWeave } from '../argyle-diamond-weave.js';
import { equilateralTriangleMesh } from '../equilateral-triangle-mesh.js';
import { diamondCheckerboardTile } from '../diamond-checkerboard-tile.js';

export const basic256: PatternGenerator[] = [
  triangleTilingRows,
  harlequinDiamondTiling,
  diamondGridWeave,
  triangleTessellationFlip,
  kiteTileMosaic,
  diamondLatticeCross,
  halfTriangleBlockTile,
  nestedTriangleRings,
  triangleDiamondBand,
  argyleDiamondWeave,
  equilateralTriangleMesh,
  diamondCheckerboardTile,
];
