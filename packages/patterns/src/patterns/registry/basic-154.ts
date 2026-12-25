import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { brickHueRotateWall } from '../brick-hue-rotate-wall.js';
import { tileShimmerDiagonalSweep } from '../tile-shimmer-diagonal-sweep.js';
import { brickStackLayOn } from '../brick-stack-lay-on.js';
import { groutLineBreathePulse } from '../grout-line-breathe-pulse.js';
import { mosaicCrestWaveGlow } from '../mosaic-crest-wave-glow.js';
import { tileSparkTwinkleGrid } from '../tile-spark-twinkle-grid.js';
import { subwayCourseShiftMarquee } from '../subway-course-shift-marquee.js';
import { checkerTileFlipCascade } from '../checker-tile-flip-cascade.js';

// Batch 154 — Structure +20 (epic pgen#2956): Bricks, Tiles & Mosaic +8 (animated).
export const basic154: PatternGenerator[] = [
  brickHueRotateWall,
  tileShimmerDiagonalSweep,
  brickStackLayOn,
  groutLineBreathePulse,
  mosaicCrestWaveGlow,
  tileSparkTwinkleGrid,
  subwayCourseShiftMarquee,
  checkerTileFlipCascade,
];
