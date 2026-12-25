import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chevronBandScroll } from '../chevron-band-scroll.js';
import { zigzagBreathingPulse } from '../zigzag-breathing-pulse.js';
import { arrowheadRowAdvance } from '../arrowhead-row-advance.js';
import { chevronCrestWave } from '../chevron-crest-wave.js';
import { flameStitchFlicker } from '../flame-stitch-flicker.js';
import { chevronZipSlide } from '../chevron-zip-slide.js';
import { nestedChevronPulse } from '../nested-chevron-pulse.js';
import { verticalZigzagShift } from '../vertical-zigzag-shift.js';
import { sawtoothRampScroll } from '../sawtooth-ramp-scroll.js';

// Batch 101 — Zigzag & Chevron family ANIMATED parity-to-30 (basic-101). 9 patterns.
export const basic101: PatternGenerator[] = [
  chevronBandScroll,
  zigzagBreathingPulse,
  arrowheadRowAdvance,
  chevronCrestWave,
  flameStitchFlicker,
  chevronZipSlide,
  nestedChevronPulse,
  verticalZigzagShift,
  sawtoothRampScroll,
];
