// Batch 278 — checks-plaids +5 (animated)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ginghamWeftShift } from '../gingham-weft-shift.js';
import { buffaloCheckPulse } from '../buffalo-check-pulse.js';
import { plaidThreadDrift } from '../plaid-thread-drift.js';
import { tartanSettCycle } from '../tartan-sett-cycle.js';
import { checkerBreatheZoom } from '../checker-breathe-zoom.js';

export const basic278: PatternGenerator[] = [
  ginghamWeftShift,
  buffaloCheckPulse,
  plaidThreadDrift,
  tartanSettCycle,
  checkerBreatheZoom,
];
