import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { halftoneDotShade } from '../halftone-dot-shade.js';
import { halftoneLineScreen } from '../halftone-line-screen.js';
import { orderedBayerDither } from '../ordered-bayer-dither.js';
import { errorDiffusionStipple } from '../error-diffusion-stipple.js';
import { risoMisregistration } from '../riso-misregistration.js';
import { cmykSeparation } from '../cmyk-separation.js';
import { newsprintScreen } from '../newsprint-screen.js';
import { crosshatchPrint } from '../crosshatch-print.js';
import { duotoneHalftone } from '../duotone-halftone.js';
import { diagonalLineScreen } from '../diagonal-line-screen.js';
import { dotGainGradient } from '../dot-gain-gradient.js';
import { stochasticDither } from '../stochastic-dither.js';

// Batch 199 — print-halftone-dither +12 (static) (epic pgen#2960)
export const basic199: PatternGenerator[] = [
  halftoneDotShade,
  halftoneLineScreen,
  orderedBayerDither,
  errorDiffusionStipple,
  risoMisregistration,
  cmykSeparation,
  newsprintScreen,
  crosshatchPrint,
  duotoneHalftone,
  diagonalLineScreen,
  dotGainGradient,
  stochasticDither,
];
