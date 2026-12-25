import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { linearGradientWash } from '../linear-gradient-wash.js';
import { conicFoundationWash } from '../conic-foundation-wash.js';
import { radialFoundationWash } from '../radial-foundation-wash.js';
import { vignetteFoundationFrame } from '../vignette-foundation-frame.js';
import { duotoneFoundationField } from '../duotone-foundation-field.js';
import { grainFoundationWash } from '../grain-foundation-wash.js';
import { bokehFoundationDots } from '../bokeh-foundation-dots.js';
import { lightLeakFoundationStreaks } from '../light-leak-foundation-streaks.js';
import { steppedFoundationGradient } from '../stepped-foundation-gradient.js';
import { colorTempFoundationGradient } from '../color-temp-foundation-gradient.js';
import { softSpotlightFoundation } from '../soft-spotlight-foundation.js';
import { meshBlobFoundationWash } from '../mesh-blob-foundation-wash.js';

// Batch 251 — foundations +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 207 (orig 130))
export const basic251: PatternGenerator[] = [
  linearGradientWash,
  conicFoundationWash,
  radialFoundationWash,
  vignetteFoundationFrame,
  duotoneFoundationField,
  grainFoundationWash,
  bokehFoundationDots,
  lightLeakFoundationStreaks,
  steppedFoundationGradient,
  colorTempFoundationGradient,
  softSpotlightFoundation,
  meshBlobFoundationWash,
];
