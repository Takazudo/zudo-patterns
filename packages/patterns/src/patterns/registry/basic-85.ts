import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { seigaihaFlow } from '../seigaiha-flow.js';
import { hanafubukiDrift } from '../hanafubuki-drift.js';
import { concentrationPulse } from '../concentration-pulse.js';
import { namiRoll } from '../nami-roll.js';
import { asanohaShimmer } from '../asanoha-shimmer.js';

// Batch 85 — Japanese & Manga family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic85: PatternGenerator[] = [
  seigaihaFlow,
  hanafubukiDrift,
  concentrationPulse,
  namiRoll,
  asanohaShimmer,
];
