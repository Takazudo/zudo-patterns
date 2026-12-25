import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { halftoneBloomSweep } from '../halftone-bloom-sweep.js';
import { moireScreenDrift } from '../moire-screen-drift.js';
import { risoRegistrationWobble } from '../riso-registration-wobble.js';
import { dotScreenOrbit } from '../dot-screen-orbit.js';
import { duotoneScreenScroll } from '../duotone-screen-scroll.js';
import { stochasticDitherBoil } from '../stochastic-dither-boil.js';
import { rosettePulseGrid } from '../rosette-pulse-grid.js';
import { engraveLineShimmer } from '../engrave-line-shimmer.js';

// Batch 107 — Print, Halftone & Dither family ANIMATED parity-to-30 (basic-107).
export const basic107: PatternGenerator[] = [
  halftoneBloomSweep,
  moireScreenDrift,
  risoRegistrationWobble,
  dotScreenOrbit,
  duotoneScreenScroll,
  stochasticDitherBoil,
  rosettePulseGrid,
  engraveLineShimmer,
];
