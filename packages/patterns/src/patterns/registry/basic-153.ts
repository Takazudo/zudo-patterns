import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { runningBondBrick } from '../running-bond-brick.js';
import { stackBondBrick } from '../stack-bond-brick.js';
import { flemishBondBrick } from '../flemish-bond-brick.js';
import { herringboneBrickWeave } from '../herringbone-brick-weave.js';
import { basketweaveTileBlocks } from '../basketweave-tile-blocks.js';
import { subwayTileBevel } from '../subway-tile-bevel.js';
import { parquetWoodBlocks } from '../parquet-wood-blocks.js';
import { hexMosaicGrout } from '../hex-mosaic-grout.js';
import { glassMosaicShards } from '../glass-mosaic-shards.js';
import { roofTileShingles } from '../roof-tile-shingles.js';
import { crazyPavingFlagstones } from '../crazy-paving-flagstones.js';
import { pennyRoundMosaic } from '../penny-round-mosaic.js';

// Batch 153 — Structure +20 (epic pgen#2956): Bricks, Tiles & Mosaic +12 (static).
export const basic153: PatternGenerator[] = [
  runningBondBrick,
  stackBondBrick,
  flemishBondBrick,
  herringboneBrickWeave,
  basketweaveTileBlocks,
  subwayTileBevel,
  parquetWoodBlocks,
  hexMosaicGrout,
  glassMosaicShards,
  roofTileShingles,
  crazyPavingFlagstones,
  pennyRoundMosaic,
];
