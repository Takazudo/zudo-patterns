import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { refractionShimmerSweep } from '../refraction-shimmer-sweep.js';
import { growingCrystalBloom } from '../growing-crystal-bloom.js';
import { kintsugiGlowTravel } from '../kintsugi-glow-travel.js';
import { glassCausticsDrift } from '../glass-caustics-drift.js';
import { sparkleFacetTwinkle } from '../sparkle-facet-twinkle.js';
import { prismFacetRotation } from '../prism-facet-rotation.js';
import { geodeRingPulse } from '../geode-ring-pulse.js';
import { frostBloomSpread } from '../frost-bloom-spread.js';
import { opalFireShift } from '../opal-fire-shift.js';
import { shardGlintSweep } from '../shard-glint-sweep.js';

// Batch 95 — Stone, Crystal & Glass family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic95: PatternGenerator[] = [
  refractionShimmerSweep,
  growingCrystalBloom,
  kintsugiGlowTravel,
  glassCausticsDrift,
  sparkleFacetTwinkle,
  prismFacetRotation,
  geodeRingPulse,
  frostBloomSpread,
  opalFireShift,
  shardGlintSweep,
];
