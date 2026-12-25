import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

import { brickColorCycle } from '../brick-color-cycle.js';
import { tileShimmerSweep } from '../tile-shimmer-sweep.js';
import { brickLayOn } from '../brick-lay-on.js';
import { groutBreathe } from '../grout-breathe.js';
import { mosaicWaveHighlight } from '../mosaic-wave-highlight.js';
import { tileTwinkle } from '../tile-twinkle.js';
import { mosaicReveal } from '../mosaic-reveal.js';
import { subwayShiftMarquee } from '../subway-shift-marquee.js';
import { hexMosaicPulse } from '../hex-mosaic-pulse.js';
import { checkerTileFlip } from '../checker-tile-flip.js';

// Batch 75 — Bricks, Tiles & Mosaic family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic75: PatternGenerator[] = [
  brickColorCycle,
  tileShimmerSweep,
  brickLayOn,
  groutBreathe,
  mosaicWaveHighlight,
  tileTwinkle,
  mosaicReveal,
  subwayShiftMarquee,
  hexMosaicPulse,
  checkerTileFlip,
];
