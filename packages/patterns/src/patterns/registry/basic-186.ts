import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { oghamStrokeMarch } from '../ogham-stroke-march.js';
import { celticKnotPulseWeave } from '../celtic-knot-pulse-weave.js';
import { triskeleSpinDrift } from '../triskele-spin-drift.js';
import { runicStaveScroll } from '../runic-stave-scroll.js';
import { fairIsleBandMarch } from '../fair-isle-band-march.js';
import { valknutOrbitCycle } from '../valknut-orbit-cycle.js';
import { nordicStarPulseBloom } from '../nordic-star-pulse-bloom.js';
import { interlaceRibbonFlow } from '../interlace-ribbon-flow.js';

// Batch 186 — celtic-nordic +8 ANIMATED (Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999).
export const basic186: PatternGenerator[] = [
  oghamStrokeMarch,
  celticKnotPulseWeave,
  triskeleSpinDrift,
  runicStaveScroll,
  fairIsleBandMarch,
  valknutOrbitCycle,
  nordicStarPulseBloom,
  interlaceRibbonFlow,
];
