import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { conicGradient } from '../conic-gradient.js';
import { duotoneSplit } from '../duotone-split.js';
import { vignette } from '../vignette.js';
import { steppedGradient } from '../stepped-gradient.js';
import { bokeh } from '../bokeh.js';
import { lightLeaks } from '../light-leaks.js';

// Batch 60 — Foundations family gap-fill (epic pgen#2800). Patterns added in Wave 2.
export const basic60: PatternGenerator[] = [
  conicGradient,
  duotoneSplit,
  vignette,
  steppedGradient,
  bokeh,
  lightLeaks,
];
