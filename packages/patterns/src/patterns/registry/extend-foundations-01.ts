import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { marbledInkFoundation } from '../marbled-ink-foundation.js';
import { causticLightFoundation } from '../caustic-light-foundation.js';

// extend-2 (foundations) — +2 static foundation washes
export const extendFoundations01: PatternGenerator[] = [
  marbledInkFoundation,
  causticLightFoundation,
];
