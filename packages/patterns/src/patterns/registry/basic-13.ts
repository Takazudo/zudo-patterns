import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { brickWall } from '../brick-wall.js';
import { basketweave } from '../basketweave.js';
import { subwayTile } from '../subway-tile.js';
import { parquet } from '../parquet.js';
import { weavePlain } from '../weave-plain.js';
import { hexagonOutline } from '../hexagon-outline.js';
import { tileOffset } from '../tile-offset.js';
import { roofTiles } from '../roof-tiles.js';

export const basic13: PatternGenerator[] = [
  brickWall,
  basketweave,
  subwayTile,
  parquet,
  weavePlain,
  hexagonOutline,
  tileOffset,
  roofTiles,
];
