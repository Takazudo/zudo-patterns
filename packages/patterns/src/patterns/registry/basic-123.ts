import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { anaglyphGrid } from '../anaglyph-grid.js';
import { chromaSplitStripes } from '../chroma-split-stripes.js';
import { stereoRings } from '../stereo-rings.js';
import { ghostedOffsetTiles } from '../ghosted-offset-tiles.js';
import { rgbShiftMesh } from '../rgb-shift-mesh.js';

// Batch 123 — Parallax 3D static pack (epic pgen#2900): Anaglyph / Chromatic Depth.
export const basic123: PatternGenerator[] = [
  anaglyphGrid,
  chromaSplitStripes,
  stereoRings,
  ghostedOffsetTiles,
  rgbShiftMesh,
];
