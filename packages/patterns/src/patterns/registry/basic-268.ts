import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rollerWaveTideScroll } from '../roller-wave-tide-scroll.js';
import { scallopFanShimmerPulse } from '../scallop-fan-shimmer-pulse.js';
import { fishScaleDriftGlint } from '../fish-scale-drift-glint.js';
import { undertowSwellHeave } from '../undertow-swell-heave.js';
import { clamshellFanPulse } from '../clamshell-fan-pulse.js';
import { ricRacZigzagWave } from '../ric-rac-zigzag-wave.js';
import { breakerCrestScroll } from '../breaker-crest-scroll.js';
import { tieredSwellRollDrift } from '../tiered-swell-roll-drift.js';

// Batch 268 — waves-scallops +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 224 (orig 137))
export const basic268: PatternGenerator[] = [
  rollerWaveTideScroll,
  scallopFanShimmerPulse,
  fishScaleDriftGlint,
  undertowSwellHeave,
  clamshellFanPulse,
  ricRacZigzagWave,
  breakerCrestScroll,
  tieredSwellRollDrift,
];
