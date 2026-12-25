import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { diamondHarlequinTile } from '../diamond-harlequin-tile.js';
import { octagonSquareTile } from '../octagon-square-tile.js';

// extend-2 (bricks-tiles-mosaic) — +2 static tile-floor patterns
export const extendBricksTilesMosaic01: PatternGenerator[] = [
  diamondHarlequinTile,
  octagonSquareTile,
];
