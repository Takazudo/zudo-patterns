import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { starsGrid } from '../stars-grid.js';
import { starsScattered } from '../stars-scattered.js';
import { heartsGrid } from '../hearts-grid.js';
import { quatrefoil } from '../quatrefoil.js';
import { fourPointStars } from '../four-point-stars.js';
import { snowflakesGeometric } from '../snowflakes-geometric.js';
import { leavesSimple } from '../leaves-simple.js';
import { raindrops } from '../raindrops.js';

/** Batch 11 — Star & simple-motif patterns (sub-issue pgen#2325). */
export const basic11: PatternGenerator[] = [
  starsGrid,
  starsScattered,
  heartsGrid,
  quatrefoil,
  fourPointStars,
  snowflakesGeometric,
  leavesSimple,
  raindrops,
];
