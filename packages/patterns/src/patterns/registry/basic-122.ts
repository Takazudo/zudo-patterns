import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { longshadowBlocks } from '../longshadow-blocks.js';
import { extrudedGlyphs } from '../extruded-glyphs.js';
import { riserColumns } from '../riser-columns.js';
import { beveledMosaic } from '../beveled-mosaic.js';
import { solidShadowDots } from '../solid-shadow-dots.js';

// Batch 122 — Parallax 3D static pack (epic pgen#2900): False Extrusion / Long Shadow.
export const basic122: PatternGenerator[] = [
  longshadowBlocks,
  extrudedGlyphs,
  riserColumns,
  beveledMosaic,
  solidShadowDots,
];
