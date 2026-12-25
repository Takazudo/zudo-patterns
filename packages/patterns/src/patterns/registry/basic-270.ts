import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { twinklingStarField } from '../twinkling-star-field.js';
import { crossPulseGrid } from '../cross-pulse-grid.js';
import { sparkleDriftVeil } from '../sparkle-drift-veil.js';
import { starSpinOrbit } from '../star-spin-orbit.js';
import { plusGridBlink } from '../plus-grid-blink.js';
import { snowflakeShimmerFall } from '../snowflake-shimmer-fall.js';
import { asteriskSpinBurst } from '../asterisk-spin-burst.js';
import { iconThrobPulse } from '../icon-throb-pulse.js';

// Batch 270 — crosses-stars-icons +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 226 (orig 139))
export const basic270: PatternGenerator[] = [
  twinklingStarField,
  crossPulseGrid,
  sparkleDriftVeil,
  starSpinOrbit,
  plusGridBlink,
  snowflakeShimmerFall,
  asteriskSpinBurst,
  iconThrobPulse,
];
