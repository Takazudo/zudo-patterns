import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

import { chevronScroll } from '../chevron-scroll.js';
import { marchingZigzag } from '../marching-zigzag.js';
import { zigzagAmplitudeBreathe } from '../zigzag-amplitude-breathe.js';
import { chevronTravelingWave } from '../chevron-traveling-wave.js';
import { zigzagColorSweep } from '../zigzag-color-sweep.js';
import { chevronAccordion } from '../chevron-accordion.js';
import { arrowheadMarch } from '../arrowhead-march.js';
import { flameZigzagFlicker } from '../flame-zigzag-flicker.js';
import { chevronSlideAlternate } from '../chevron-slide-alternate.js';
import { zigzagTravelingBump } from '../zigzag-traveling-bump.js';

// Batch 70 — Zigzag & Chevron family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic70: PatternGenerator[] = [
  chevronScroll,
  marchingZigzag,
  zigzagAmplitudeBreathe,
  chevronTravelingWave,
  zigzagColorSweep,
  chevronAccordion,
  arrowheadMarch,
  flameZigzagFlicker,
  chevronSlideAlternate,
  zigzagTravelingBump,
];
