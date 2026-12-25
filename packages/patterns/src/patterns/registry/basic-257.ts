import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chevronBandStack } from '../chevron-band-stack.js';
import { zigzagStripeWeave } from '../zigzag-stripe-weave.js';
import { flameStitchLoom } from '../flame-stitch-loom.js';
import { sawtoothStripeRun } from '../sawtooth-stripe-run.js';
import { daggerPointStripes } from '../dagger-point-stripes.js';
import { nestedChevronNest } from '../nested-chevron-nest.js';
import { doubleZigzagTwin } from '../double-zigzag-twin.js';
import { herringboneZigzagBreak } from '../herringbone-zigzag-break.js';
import { peakValleyBands } from '../peak-valley-bands.js';
import { brokenZigzagShards } from '../broken-zigzag-shards.js';
import { chevronArrowMarch } from '../chevron-arrow-march.js';
import { lightningZigzagBolt } from '../lightning-zigzag-bolt.js';

// Batch 257 — zigzag-chevron +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 213 (orig 136))
export const basic257: PatternGenerator[] = [
  chevronBandStack,
  zigzagStripeWeave,
  flameStitchLoom,
  sawtoothStripeRun,
  daggerPointStripes,
  nestedChevronNest,
  doubleZigzagTwin,
  herringboneZigzagBreak,
  peakValleyBands,
  brokenZigzagShards,
  chevronArrowMarch,
  lightningZigzagBolt,
];
