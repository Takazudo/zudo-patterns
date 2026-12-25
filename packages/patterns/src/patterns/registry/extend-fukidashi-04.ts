import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { thoughtCloudPuff } from '../thought-cloud-puff.js';
import { dreamCloudDrift } from '../dream-cloud-drift.js';
import { radiantThoughtRays } from '../radiant-thought-rays.js';
import { mellowCloudBalloon } from '../mellow-cloud-balloon.js';
import { balloonTailPointers } from '../balloon-tail-pointers.js';

// Fukidashi batch #4 — 5 STATIC thought/cloud balloon patterns (open interiors).
export const extendFukidashi04: PatternGenerator[] = [
  thoughtCloudPuff,
  dreamCloudDrift,
  radiantThoughtRays,
  mellowCloudBalloon,
  balloonTailPointers,
];
