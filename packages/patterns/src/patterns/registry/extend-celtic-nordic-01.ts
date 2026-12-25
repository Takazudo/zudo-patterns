// extend-2 — celtic-nordic +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { vikingRingChain } from '../viking-ring-chain.js';
import { nordicWeaveCross } from '../nordic-weave-cross.js';

export const extendCelticNordic01: PatternGenerator[] = [
  vikingRingChain,
  nordicWeaveCross,
];
