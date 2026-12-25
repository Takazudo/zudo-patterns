import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { floatingTiles } from '../floating-tiles.js';
import { hoverCards } from '../hover-cards.js';
import { popoutStuds } from '../popout-studs.js';
import { liftedQuilt } from '../lifted-quilt.js';
import { rivetLift } from '../rivet-lift.js';

// Batch 126 — Parallax 3D static pack (epic pgen#2900): Floating Tile Relief.
export const basic126: PatternGenerator[] = [
  floatingTiles,
  hoverCards,
  popoutStuds,
  liftedQuilt,
  rivetLift,
];
