import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { scallopFishScaleRows } from '../scallop-fish-scale-rows.js';
import { waveSineBands } from '../wave-sine-bands.js';
import { scallopShellArcGrid } from '../scallop-shell-arc-grid.js';
import { oceanSwellRipples } from '../ocean-swell-ripples.js';
import { scallopFanTiles } from '../scallop-fan-tiles.js';
import { undulatingWaveStripes } from '../undulating-wave-stripes.js';
import { clamshellScallopStack } from '../clamshell-scallop-stack.js';
import { waveCrestContours } from '../wave-crest-contours.js';
import { scallopEdgeTrimRows } from '../scallop-edge-trim-rows.js';
import { doubleWaveInterleave } from '../double-wave-interleave.js';
import { scallopDotArches } from '../scallop-dot-arches.js';
import { rollingWaveLattice } from '../rolling-wave-lattice.js';

/**
 * basic-138 — waves-scallops +12 (static). Twelve new static waves & scallops
 * patterns (pgen#2934): scallop fish-scale rows, wave sine bands, scallop shell arc
 * grid, ocean swell ripples, scallop fan tiles, undulating wave stripes,
 * clamshell scallop stack, wave crest contours, scallop edge trim rows, double
 * wave interleave, scallop dot arches, and rolling wave lattice.
 */
export const basic138: PatternGenerator[] = [
  scallopFishScaleRows,
  waveSineBands,
  scallopShellArcGrid,
  oceanSwellRipples,
  scallopFanTiles,
  undulatingWaveStripes,
  clamshellScallopStack,
  waveCrestContours,
  scallopEdgeTrimRows,
  doubleWaveInterleave,
  scallopDotArches,
  rollingWaveLattice,
];
