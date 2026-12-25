import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { dreamCloudFloat } from '../dream-cloud-float.js';
import { thoughtPuffRise } from '../thought-puff-rise.js';
import { mellowCloudSway } from '../mellow-cloud-sway.js';
import { radiantRaysRotate } from '../radiant-rays-rotate.js';

// Fukidashi batch #9 — 4 new ANIMATED drifting thought-cloud patterns (pgen#3235).
export const extendFukidashi09: PatternGenerator[] = [
  dreamCloudFloat,
  thoughtPuffRise,
  mellowCloudSway,
  radiantRaysRotate,
];
