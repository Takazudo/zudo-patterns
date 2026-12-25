import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { crystalShardGlow } from '../crystal-shard-glow.js';
import { inkBloomDiffuse } from '../ink-bloom-diffuse.js';

export const extendGlowLiquidCosmic01: PatternGenerator[] = [
  crystalShardGlow,
  inkBloomDiffuse,
];
