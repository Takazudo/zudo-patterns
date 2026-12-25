import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cornerBlobBloom } from '../corner-blob-bloom.js';
import { grainyGradientOrbs } from '../grainy-gradient-orbs.js';
import { oversizedArcOverlap } from '../oversized-arc-overlap.js';
import { shapePileBottom } from '../shape-pile-bottom.js';
import { sprigWreathFrame } from '../sprig-wreath-frame.js';

export const illustrated50B10: PatternGenerator[] = [
  cornerBlobBloom,
  sprigWreathFrame,
  oversizedArcOverlap,
  shapePileBottom,
  grainyGradientOrbs,
];
