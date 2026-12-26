import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { catAndFishTiles } from '../cat-and-fish-tiles.js';
import { inkBrushWrestlers } from '../ink-brush-wrestlers.js';
import { mosaicFloorSweepers } from '../mosaic-floor-sweepers.js';
import { paperStreamerCats } from '../paper-streamer-cats.js';
import { skiLiftLabyrinth } from '../ski-lift-labyrinth.js';

export const creative50r30B03: PatternGenerator[] = [
  mosaicFloorSweepers,
  paperStreamerCats,
  inkBrushWrestlers,
  skiLiftLabyrinth,
  catAndFishTiles,
];
