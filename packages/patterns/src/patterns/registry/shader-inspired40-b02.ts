import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { anodizedInterferenceBands } from '../anodized-interference-bands.js';
import { chromaticPenumbraLattice } from '../chromatic-penumbra-lattice.js';
import { seaSurfaceSunglint } from '../sea-surface-sunglint.js';
import { frostThawWindows } from '../frost-thaw-windows.js';

/** Shader-Inspired Patterns 40 — issue pgen#4977 interference-surface batch B02. */
export const shaderInspired40B02: PatternGenerator[] = [
  anodizedInterferenceBands,
  chromaticPenumbraLattice,
  seaSurfaceSunglint,
  frostThawWindows,
];
