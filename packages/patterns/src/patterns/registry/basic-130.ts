import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { echoTrailShards } from '../echo-trail-shards.js';
import { speedStreakGrid } from '../speed-streak-grid.js';
import { cometTrailField } from '../comet-trail-field.js';
import { motionGhostBars } from '../motion-ghost-bars.js';
import { trailingOrbs } from '../trailing-orbs.js';

// Batch 130 — Parallax 3D static pack (epic pgen#2900): Echo / Motion-Trail Parallax.
export const basic130: PatternGenerator[] = [
  echoTrailShards,
  speedStreakGrid,
  cometTrailField,
  motionGhostBars,
  trailingOrbs,
];
