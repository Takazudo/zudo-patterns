import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { twinklingStars } from '../twinkling-stars.js';
import { spinningCrosses } from '../spinning-crosses.js';
import { pulsingIcons } from '../pulsing-icons.js';
import { sequentialBlink } from '../sequential-blink.js';
import { driftingSparkle } from '../drifting-sparkle.js';
import { rotatingPlusGrid } from '../rotating-plus-grid.js';
import { beatingHearts } from '../beating-hearts.js';
import { shootingStars } from '../shooting-stars.js';
import { morphingCrossStar } from '../morphing-cross-star.js';
import { orbitingSparks } from '../orbiting-sparks.js';

// Batch 73 — Crosses, Stars & Icons family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic73: PatternGenerator[] = [
  twinklingStars,
  spinningCrosses,
  pulsingIcons,
  sequentialBlink,
  driftingSparkle,
  rotatingPlusGrid,
  beatingHearts,
  shootingStars,
  morphingCrossStar,
  orbitingSparks,
];
