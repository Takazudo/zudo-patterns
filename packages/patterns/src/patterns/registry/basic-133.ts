import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pennyDotMosaic } from '../penny-dot-mosaic.js';
import { pinDotWeave } from '../pin-dot-weave.js';
import { polkaDotCascade } from '../polka-dot-cascade.js';
import { stippleShadeField } from '../stipple-shade-field.js';
import { dotGridCrossAccent } from '../dot-grid-cross-accent.js';
import { dotGridRingAccent } from '../dot-grid-ring-accent.js';
import { dualRadiusDotField } from '../dual-radius-dot-field.js';
import { confettiScatterBurst } from '../confetti-scatter-burst.js';
import { dotSpiralGalaxy } from '../dot-spiral-galaxy.js';
import { dotGradientFieldFade } from '../dot-gradient-field-fade.js';
import { pearlStringCurtain } from '../pearl-string-curtain.js';
import { rippleDotPulseField } from '../ripple-dot-pulse-field.js';

// Batch 133 — Dots & Spots +12 (static), epic pgen#2939: polka/pin/penny dots,
// stipple fields, dot grids with cross/ring accents, two-size dots, confetti,
// dot spirals, dot gradient fields, pearl strings, ripple-dot fields.
export const basic133: PatternGenerator[] = [
  pennyDotMosaic,
  pinDotWeave,
  polkaDotCascade,
  stippleShadeField,
  dotGridCrossAccent,
  dotGridRingAccent,
  dualRadiusDotField,
  confettiScatterBurst,
  dotSpiralGalaxy,
  dotGradientFieldFade,
  pearlStringCurtain,
  rippleDotPulseField,
];
