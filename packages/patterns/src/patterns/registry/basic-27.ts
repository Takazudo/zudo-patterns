import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pebbleMosaic } from '../pebble-mosaic.js';
import { hexMosaic } from '../hex-mosaic.js';
import { glassMosaic } from '../glass-mosaic.js';
import { stainedGlass } from '../stained-glass.js';
import { crackedGlaze } from '../cracked-glaze.js';
import { shatteredShards } from '../shattered-shards.js';
import { crazyPaving } from '../crazy-paving.js';
import { mosaicFan } from '../mosaic-fan.js';
import { pinwheelMosaic } from '../pinwheel-mosaic.js';
import { opusTessellatum } from '../opus-tessellatum.js';
import { marbleInlay } from '../marble-inlay.js';
import { cosmati } from '../cosmati.js';

// Batch 27 — Mosaic / Tile theme.
export const basic27: PatternGenerator[] = [
  pebbleMosaic,
  hexMosaic,
  glassMosaic,
  stainedGlass,
  crackedGlaze,
  shatteredShards,
  crazyPaving,
  mosaicFan,
  pinwheelMosaic,
  opusTessellatum,
  marbleInlay,
  cosmati,
];
