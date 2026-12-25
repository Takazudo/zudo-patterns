import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { candyStripeScroll } from '../candy-stripe-scroll.js';
import { taperedStripeBreathe } from '../tapered-stripe-breathe.js';
import { ribbonFoldWave } from '../ribbon-fold-wave.js';

// Batch 113 — Stripes & Lines family ANIMATED parity-to-30 gap-fill (parity30/stripes-lines).
export const basic113: PatternGenerator[] = [
  candyStripeScroll,
  taperedStripeBreathe,
  ribbonFoldWave,
];
