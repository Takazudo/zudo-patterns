// Batch 276 — stripes-lines +5 (animated)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pinstripeMarchRoll } from '../pinstripe-march-roll.js';
import { ruleLineScroll } from '../rule-line-scroll.js';
import { bandPulseGlow } from '../band-pulse-glow.js';
import { hatchSlideShift } from '../hatch-slide-shift.js';
import { doubleLineDrift } from '../double-line-drift.js';

export const basic276: PatternGenerator[] = [
  pinstripeMarchRoll,
  ruleLineScroll,
  bandPulseGlow,
  hatchSlideShift,
  doubleLineDrift,
];
